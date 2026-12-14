"""
Prépare la production réelle RTE livrée par le Groupe 2 pour le site.

Entrée (livrable D2.2 du Groupe 2) : production_nucleaire.csv, avec les colonnes
  unit_name      nom du groupe de production chez RTE (ex. "BUGEY 2")
  datetime_utc   début du pas de temps, en UTC (ex. "2025-01-01T00:00:00Z")
  production_mw  production réalisée moyenne sur le pas de temps, en MW
Le séparateur (virgule ou point-virgule) est détecté. Le pas de temps peut être
de 15 min, 30 min ou 1 h : tout est ramené à une moyenne horaire.

Sorties :
  - src/assets/production_horaire.json : un point par heure sur les N derniers
    jours du CSV (62 par défaut, comme donnees.json). Carte et panneau.
  - src/assets/production_journaliere.json : moyenne journalière (jour de Paris)
    sur tout l'historique. Dates plus anciennes et graphiques longs.
  - src/assets/centrales_infos.json : ajout, pour chaque réacteur, de
    production_annuelle_mwh, production_couverture et sources.production.
    Le reste du fichier n'est pas modifié.

Rapprochement des noms : colonne nom_rte_production de
correspondance_reacteurs.csv si elle est remplie, sinon nom identique à
units.json ou au nom OpenData EDF après normalisation (build_correspondance.py).
Les noms RTE non rapprochés sont listés et ignorés.

Règles (les mêmes que pour la fiche) : aucune valeur inventée ; une heure sans
donnée reste null ; un fichier n'est écrit que si tous les contrôles passent.

Lancement (depuis la racine du projet) :
  python data_groupe1/build_production.py
Le CSV est cherché dans cet ordre : option --csv, clé "production_csv" de
data_groupe1/chemins_locaux.json (fichier local non versionné, voir
chemins_locaux.exemple.json), puis production_nucleaire.csv à la racine.
Options :
  --csv CHEMIN             CSV à utiliser (prioritaire sur chemins_locaux.json)
  --jours-horaire N        fenêtre du fichier horaire (62 par défaut)
  --maj-correspondance     écrit les rapprochements trouvés dans nom_rte_production
  --sortie DOSSIER         écrit les JSON ailleurs que dans src/assets (tests)
"""

import argparse
import csv
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
from build_correspondance import normaliser  # noqa: E402
import chemins_locaux  # noqa: E402

PARIS = ZoneInfo("Europe/Paris")
UNITS_JSON = ROOT / "src" / "assets" / "units.json"
CORRESPONDANCE_CSV = HERE / "correspondance_reacteurs.csv"
ASSETS = ROOT / "src" / "assets"
CSV_DEFAUT = ROOT / "production_nucleaire.csv"

COLONNES = ("unit_name", "datetime_utc", "production_mw")
SOURCE_PRODUCTION = (
    "RTE, production réalisée par groupe de production (https://data.rte-france.com), "
    "fichier production_nucleaire.csv du Groupe 2"
)
# Une journée n'a de moyenne que si au moins la moitié de ses heures est connue.
COUVERTURE_MIN_JOUR = 0.5
# Production au-dessus de 110 % de la puissance nominale : signalée, gardée.
SEUIL_ANOMALIE = 1.10


# ─── Lecture et contrôles ─────────────────────────────────────────────────────

def lire_csv(chemin: Path) -> pd.DataFrame:
    if not chemin.exists():
        raise FileNotFoundError(f"{chemin} introuvable (livrable D2.2 du Groupe 2).")
    with open(chemin, encoding="utf-8-sig") as f:
        entete = f.readline()
    sep = ";" if entete.count(";") > entete.count(",") else ","
    df = pd.read_csv(chemin, sep=sep, encoding="utf-8-sig", dtype={"unit_name": str})
    df.columns = [c.strip().lower() for c in df.columns]
    manquantes = [c for c in COLONNES if c not in df.columns]
    if manquantes:
        raise ValueError(f"colonnes manquantes dans {chemin.name} : {manquantes} "
                         f"(attendu : {', '.join(COLONNES)} ; trouvé : {list(df.columns)})")
    df = df[list(COLONNES)].copy()
    df["unit_name"] = df["unit_name"].str.strip()
    df["datetime_utc"] = pd.to_datetime(df["datetime_utc"], utc=True, errors="coerce")
    df["production_mw"] = pd.to_numeric(df["production_mw"], errors="coerce")
    return df


def index_noms(units, corresp_lignes):
    """Nom RTE normalisé -> nom units.json."""
    idx = {}
    for u in units:
        idx[normaliser(u["unit"])] = u["unit"]
    for ligne in corresp_lignes:
        cible = ligne["nom_units_json"]
        if ligne.get("nom_edf_opendata"):
            idx.setdefault(normaliser(ligne["nom_edf_opendata"]), cible)
        if ligne.get("nom_rte_production"):
            idx[normaliser(ligne["nom_rte_production"])] = cible  # prioritaire
    return idx


def lire_correspondance():
    if not CORRESPONDANCE_CSV.exists():
        return [], []
    with open(CORRESPONDANCE_CSV, encoding="utf-8", newline="") as f:
        lecteur = csv.DictReader(f)
        return list(lecteur), lecteur.fieldnames


# ─── Calculs ──────────────────────────────────────────────────────────────────

def horaire(df: pd.DataFrame) -> pd.DataFrame:
    """Moyenne horaire par réacteur : index = heure UTC, colonnes = réacteurs."""
    df = df.assign(heure=df["datetime_utc"].dt.floor("h"))
    return df.pivot_table(index="heure", columns="unit", values="production_mw", aggfunc="mean")


def grille_complete(h: pd.DataFrame) -> pd.DataFrame:
    """Ajoute les heures absentes (valeur NaN) entre la première et la dernière."""
    toutes = pd.date_range(h.index.min(), h.index.max(), freq="h", tz="UTC")
    return h.reindex(toutes)


def retirer_heures_toutes_nulles(h: pd.DataFrame) -> tuple[pd.DataFrame, int]:
    """Heures où TOUS les réacteurs renseignés valent exactement 0 → NaN.

    Un parc entier à 0 MW n'arrive jamais : ce sont des trous du fichier RTE
    remplis par des zéros (ex. toute la journée du 06/01/2022). Les laisser
    ferait chuter les courbes à 0 et compterait ces heures comme couvertes.
    """
    renseignes = h.notna().sum(axis=1)
    nulles = (renseignes >= 10) & (h.fillna(0) == 0).all(axis=1)
    h = h.copy()
    h.loc[nulles] = float("nan")
    return h, int(nulles.sum())


def en_liste(serie: pd.Series):
    return [None if pd.isna(v) else int(round(v)) for v in serie]


def journalier(h: pd.DataFrame):
    """Moyenne par jour de Paris ; null si moins de COUVERTURE_MIN_JOUR des heures."""
    loc = h.tz_convert(PARIS)
    jour = loc.index.normalize()
    moy = loc.groupby(jour).mean()
    nb = loc.groupby(jour).count()
    heures = loc.groupby(jour).size()  # 23, 24 ou 25 selon l'heure d'été
    couverture = nb.div(heures, axis=0)
    moy = moy.where(couverture >= COUVERTURE_MIN_JOUR)
    return moy


def periodes_service(h: pd.DataFrame, arrets: dict):
    """
    Période de service de chaque réacteur, pour le calcul de la couverture :
    - début : première heure publiée par RTE pour ce réacteur, si elle est
      postérieure au début du fichier (réacteur mis en service en cours de route,
      ex. FLAMANVILLE 3) ; sinon pas de borne ;
    - fin : date d'arrêt définitif de la fiche (centrales_infos.json), sinon pas de borne.
    """
    debut_fichier = h.index.min()
    periodes = {}
    for unit in h.columns:
        premiere = h[unit].first_valid_index()
        debut = premiere if premiere is not None and premiere > debut_fichier else None
        fin = pd.Timestamp(arrets[unit], tz=PARIS) if arrets.get(unit) else None
        periodes[unit] = (debut, fin)
    return periodes


def annuel(h: pd.DataFrame, periodes: dict):
    """
    Énergie annuelle (MWh) = somme des moyennes horaires, par année de Paris.
    Couverture = heures connues / heures de service du réacteur dans l'année
    (1.0 = année complète). Les heures avant la mise en service ou après l'arrêt
    définitif ne comptent pas comme manquantes.
    """
    loc = h.tz_convert(PARIS)
    annee = loc.index.year
    energie = loc.groupby(annee).sum(min_count=1)
    connues = loc.groupby(annee).count()
    resultat = {}
    for unit in h.columns:
        par_an, couv = {}, {}
        for a in energie.index:
            if connues.at[a, unit] == 0:
                continue
            debut = pd.Timestamp(year=a, month=1, day=1, tz=PARIS)
            fin = pd.Timestamp(year=a + 1, month=1, day=1, tz=PARIS)
            service_debut, service_fin = periodes.get(unit, (None, None))
            if service_debut is not None:
                debut = max(debut, service_debut)
            if service_fin is not None:
                fin = min(fin, service_fin)
            heures_annee = (fin - debut) / pd.Timedelta(hours=1)
            if heures_annee <= 0:
                continue
            par_an[str(a)] = int(round(energie.at[a, unit]))
            couv[str(a)] = round(min(1.0, connues.at[a, unit] / heures_annee), 3)
        resultat[unit] = (par_an or None, couv or None)
    return resultat


def ecrire_json(chemin: Path, data, indent=None):
    chemin.parent.mkdir(parents=True, exist_ok=True)
    tmp = chemin.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=indent, separators=None if indent else (",", ":"))
        f.write("\n")
    os.replace(tmp, chemin)


def enrichir_infos(infos: dict, annuels: dict, source: str) -> int:
    """Ajoute la production annuelle aux fiches. Renvoie le nombre de réacteurs remplis."""
    remplis = 0
    for nom, fiche in infos.items():
        if nom.startswith("_"):
            continue
        par_an, couv = annuels.get(nom, (None, None))
        fiche["production_annuelle_mwh"] = par_an
        fiche["production_couverture"] = couv
        fiche.setdefault("sources", {})["production"] = source if par_an else None
        remplis += bool(par_an)
    return remplis


# ─── Programme principal ──────────────────────────────────────────────────────

def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--csv", type=Path, default=None)
    p.add_argument("--jours-horaire", type=int, default=62)
    p.add_argument("--maj-correspondance", action="store_true")
    p.add_argument("--sortie", type=Path, default=ASSETS)
    args = p.parse_args(argv)

    try:
        args.csv, origine = chemins_locaux.production_csv(args.csv)
        print(f"CSV de production : {args.csv} ({origine})")
        if not args.csv.exists():
            raise FileNotFoundError(
                f"{args.csv} introuvable. Indiquer son emplacement dans "
                f"data_groupe1/chemins_locaux.json (clé production_csv, modèle : "
                f"chemins_locaux.exemple.json) ou avec --csv.")
        df = lire_csv(args.csv)
    except (FileNotFoundError, ValueError) as exc:
        print(f"ERREUR : {exc}", file=sys.stderr)
        print("Aucun fichier n'a été modifié.", file=sys.stderr)
        return 1

    with open(UNITS_JSON, encoding="utf-8") as f:
        units = json.load(f)
    nominal = {u["unit"]: u.get("nominal") for u in units}
    corresp, champs = lire_correspondance()
    idx = index_noms(units, corresp)

    # Lignes illisibles
    brutes = len(df)
    invalides = df["datetime_utc"].isna() | df["production_mw"].isna() | df["unit_name"].isna()
    df = df[~invalides]

    # Rapprochement des noms
    df = df.assign(unit=df["unit_name"].map(lambda n: idx.get(normaliser(n))))
    non_rapproches = sorted(df.loc[df["unit"].isna(), "unit_name"].unique())
    rapprochement = (df.dropna(subset=["unit"]).groupby("unit")["unit_name"]
                     .agg(lambda s: sorted(s.unique())).to_dict())
    doubles = {u: n for u, n in rapprochement.items() if len(n) > 1}
    if doubles:
        print(f"ERREUR : plusieurs noms RTE pour un même réacteur : {doubles}", file=sys.stderr)
        print("Aucun fichier n'a été modifié.", file=sys.stderr)
        return 1
    df = df.dropna(subset=["unit"])
    if df.empty:
        print("ERREUR : aucun nom RTE rapproché de units.json.", file=sys.stderr)
        print(f"Noms trouvés dans le CSV : {non_rapproches[:20]}", file=sys.stderr)
        print("Remplir la colonne nom_rte_production de correspondance_reacteurs.csv.", file=sys.stderr)
        return 1

    # Doublons (même réacteur, même instant) : on garde la dernière ligne
    doublons = int(df.duplicated(subset=["unit", "datetime_utc"], keep="last").sum())
    df = df.drop_duplicates(subset=["unit", "datetime_utc"], keep="last")

    # Pas de temps détecté (médiane des écarts, tous réacteurs)
    pas = (df.sort_values("datetime_utc").groupby("unit")["datetime_utc"].diff().dropna().median())
    if pd.notna(pas) and pas > pd.Timedelta(hours=1):
        print(f"ERREUR : pas de temps de {pas}, plus long qu'une heure. "
              "Le format attendu est horaire ou plus fin.", file=sys.stderr)
        return 1

    h = grille_complete(horaire(df))
    h, nb_nulles = retirer_heures_toutes_nulles(h)
    if nb_nulles:
        print(f"  {nb_nulles} heures où tous les réacteurs valent 0 (trous du fichier RTE) : traitées comme absentes")

    # Contrôles signalés (données gardées telles quelles)
    negatives = int((df["production_mw"] < 0).sum())
    anomalies = []
    for unit in h.columns:
        nom_mw = nominal.get(unit)
        if nom_mw:
            maxi = h[unit].max()
            if pd.notna(maxi) and maxi > SEUIL_ANOMALIE * nom_mw:
                anomalies.append((unit, int(round(maxi)), nom_mw))

    # Sorties
    fin = h.index.max()
    debut_h = max(h.index.min(), fin - pd.Timedelta(days=args.jours_horaire) + pd.Timedelta(hours=1))
    hh = h.loc[debut_h:]
    j = journalier(h)

    infos_path = args.sortie / "centrales_infos.json"
    if not infos_path.exists() and args.sortie != ASSETS:
        infos_path = ASSETS / "centrales_infos.json"
    infos = None
    if infos_path.exists():
        with open(infos_path, encoding="utf-8") as f:
            infos = json.load(f)
    arrets = {n: f.get("date_arret_definitif") for n, f in (infos or {}).items() if not n.startswith("_")}
    an = annuel(h, periodes_service(h, arrets))

    genere_le = datetime.now(PARIS).isoformat(timespec="minutes")
    meta = {
        "source": SOURCE_PRODUCTION,
        "fichier": args.csv.name,
        "genere_le": genere_le,
        "premiere_heure_utc": h.index.min().isoformat(),
        "derniere_heure_utc": fin.isoformat(),
        "unite": "MW (moyenne sur le pas de temps)",
        "reacteurs": sorted(h.columns),
    }
    horaire_json = {
        "_meta": {**meta, "pas": "1 h", "fenetre_jours": args.jours_horaire},
        "debut_utc": hh.index.min().strftime("%Y-%m-%dT%H:%M:%SZ"),
        "pas_s": 3600,
        "unites": {u: en_liste(hh[u]) for u in sorted(hh.columns)},
    }
    journalier_json = {
        "_meta": {**meta, "pas": "1 jour (moyenne, jour de Paris)",
                  "couverture_min_jour": COUVERTURE_MIN_JOUR},
        "debut": j.index.min().strftime("%Y-%m-%d"),
        "unites": {u: en_liste(j[u]) for u in sorted(j.columns)},
    }
    ecrire_json(args.sortie / "production_horaire.json", horaire_json)
    ecrire_json(args.sortie / "production_journaliere.json", journalier_json)

    remplis = None
    if infos is not None:
        source = f"{SOURCE_PRODUCTION} (données jusqu'au {fin.tz_convert(PARIS).date().isoformat()})"
        remplis = enrichir_infos(infos, an, source)
        infos["_meta_production"] = {
            **{k: meta[k] for k in ("source", "fichier", "genere_le", "premiere_heure_utc", "derniere_heure_utc")},
            "definitions": {
                "production_annuelle_mwh": "Somme des moyennes horaires de l'année (année de Paris), en MWh.",
                "production_couverture": "Part des heures de service de l'année présentes dans le CSV (1 = année complète). "
                                         "Service : de la 1re heure publiée par RTE (si postérieure au début du fichier) "
                                         "à l'arrêt définitif.",
            },
        }
        ecrire_json(args.sortie / "centrales_infos.json", infos, indent=2)

    if args.maj_correspondance and corresp:
        for ligne in corresp:
            noms = rapprochement.get(ligne["nom_units_json"])
            if noms and not ligne.get("nom_rte_production"):
                ligne["nom_rte_production"] = noms[0]
        tmp = CORRESPONDANCE_CSV.with_suffix(".csv.tmp")
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=champs, lineterminator="\n")
            w.writeheader()
            w.writerows(corresp)
        os.replace(tmp, CORRESPONDANCE_CSV)

    # Compte rendu
    rel = lambda p: p.relative_to(ROOT) if p.is_relative_to(ROOT) else p  # noqa: E731
    print(f"Lu : {args.csv} ({brutes} lignes, {int(invalides.sum())} illisibles, {doublons} doublons retirés)")
    print(f"Pas de temps détecté : {pas} ; période : {h.index.min()} → {fin} (UTC)")
    print(f"Réacteurs rapprochés : {h.shape[1]}/{len(units)}")
    absents = sorted(set(nominal) - set(h.columns))
    if absents:
        print(f"  sans production dans le CSV : {absents}")
    if non_rapproches:
        print(f"Noms RTE non rapprochés (ignorés) : {non_rapproches}")
    print(f"Écrit : {rel(args.sortie / 'production_horaire.json')} ({len(hh)} heures)")
    print(f"Écrit : {rel(args.sortie / 'production_journaliere.json')} ({len(j)} jours)")
    if remplis is not None:
        print(f"Écrit : {rel(args.sortie / 'centrales_infos.json')} (production annuelle pour {remplis} réacteurs)")
    if args.maj_correspondance:
        print(f"Écrit : {rel(CORRESPONDANCE_CSV)} (colonne nom_rte_production)")
    if negatives:
        print(f"À vérifier : {negatives} valeurs négatives (consommation des auxiliaires ?), gardées telles quelles.")
    if anomalies:
        print(f"À vérifier : production au-dessus de {SEUIL_ANOMALIE:.0%} du nominal :")
        for unit, maxi, nom_mw in anomalies:
            print(f"  {unit:<16} max {maxi} MW | nominal {nom_mw} MW")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""
Diagnostic des arrêts absents de events.json.

Pourquoi : face à la production RTE, environ 10 % des heures montrent un réacteur
« sans arrêt déclaré » sur le site alors qu'il ne produit rien (ex. PALUEL 2 de
2016 à 2018, FLAMANVILLE 1 et 2 d'octobre 2019 à juin 2020). Les arrêts existent
chez EDF : ils sont écartés quelque part dans convert.py. Ce script dit où.

Pour chaque réacteur et chaque date demandés, il liste toutes les publications
brutes de l'API dont la période couvre la date, avec le verdict de convert.py :
  - GARDÉ               : dernière version d'une publication active ;
  - REMPLACÉ par _NNN   : une version plus récente de la même publication existe ;
  - EXCLU (raison)      : statut exclu, puissance nominale nulle, dates invalides.
Il donne ensuite, sur tout le jeu, les statuts rencontrés et le nombre de
publications entièrement écartées parce que leur DERNIÈRE version est exclue.

Données : le fichier brut le plus récent de data_groupe1/cache/
(indisponibilites_brutes_AAAA-MM-JJ.json, écrit par sources_edf.get_outages),
ou un fichier donné avec --brut, ou l'API avec --api (token EDF requis).

Lancement (depuis la racine du projet) :
  python data_groupe1/diagnostic_indisponibilites.py
  python data_groupe1/diagnostic_indisponibilites.py --api
  python data_groupe1/diagnostic_indisponibilites.py --cas "PALUEL 2@2017-05-01" "BUGEY 5@2016-03-01"
"""

import argparse
import json
import os
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))
import convert  # noqa: E402  (main() n'est pas exécuté à l'import)

CACHE_DIR = HERE / "cache"

# Trous repérés en comparant events.json à la production RTE (2026-12-07)
CAS_DEFAUT = [
    "PALUEL 2@2017-05-01",
    "FESSENHEIM 2@2017-05-01",
    "FLAMANVILLE 1@2020-02-01",
    "FLAMANVILLE 2@2020-02-01",
    "CHOOZ 1@2023-01-15",
    "CIVAUX 2@2023-01-15",
    "GRAVELINES 1@2023-08-01",
    "BUGEY 5@2016-03-01",
]


def charger_brut(args):
    if args.api:
        os.chdir(ROOT)  # get_api_token lit api_config.json dans le répertoire courant
        token = convert.get_api_token()
        if not token:
            sys.exit("ERREUR : pas de token EDF (api_config.json ou EDF_API_TOKEN).")
        return convert.fetch_outages_raw(token), "API EDF"
    chemin = args.brut
    if chemin is None:
        fichiers = sorted(CACHE_DIR.glob("indisponibilites_brutes_*.json"))
        if not fichiers:
            sys.exit("ERREUR : aucun fichier brut dans data_groupe1/cache/. "
                     "Relancer avec --api, ou lancer d'abord build_centrales_infos.py.")
        chemin = fichiers[-1]
    with open(chemin, encoding="utf-8") as f:
        return json.load(f), str(chemin)


def verdicts(records):
    """Reproduit le filtrage de convert.load_outages_from_api, avec la raison."""
    best = {}
    for i, r in enumerate(records):
        pub = str(r.get("publication_id", "")).strip()
        if not pub:
            continue
        cle, rang = convert.cle_publication(pub, r.get("version"))
        if rang > best.get(cle, ((-1, -1), None))[0]:
            best[cle] = (rang, i)

    res = []
    for i, r in enumerate(records):
        pub = str(r.get("publication_id", "")).strip()
        if not pub:
            res.append("EXCLU (publication_id vide)")
            continue
        cle, _ = convert.cle_publication(pub, r.get("version"))
        if best[cle][1] != i:
            gagnant = records[best[cle][1]]
            res.append(f"REMPLACÉ par {gagnant.get('publication_id', '')[-4:]}")
            continue
        res.append(raison_exclusion(r) or "GARDÉ")
    return res, best


def raison_exclusion(r):
    status = str(r.get("outage_status", "")).strip()
    if status in convert.EXCLUDED_STATUSES or "annul" in status.lower():
        return f"EXCLU (statut « {status} »)"
    if not str(r.get("unit_name", "")).strip():
        return "EXCLU (unit_name vide)"
    b = convert.parse_dt(str(r.get("outage_begin_dt_utc", "")))
    e = convert.parse_dt(str(r.get("outage_end_dt_utc", "")))
    if not b or not e or e <= b:
        return "EXCLU (dates invalides)"
    try:
        nominal = float(r.get("nominal_capacity_mw") or 0)
    except (ValueError, TypeError):
        nominal = 0.0
    if nominal == 0:
        return "EXCLU (puissance nominale nulle)"
    return None


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Diagnostic des arrêts écartés par convert.py")
    p.add_argument("--brut", type=Path, help="fichier JSON brut de l'API")
    p.add_argument("--api", action="store_true", help="télécharge les données (token EDF)")
    p.add_argument("--cas", nargs="+", default=CAS_DEFAUT, help='"RÉACTEUR@AAAA-MM-JJ"')
    args = p.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")  # accents dans la console Windows

    records, origine = charger_brut(args)
    verdict, best = verdicts(records)
    print(f"Source : {origine} ({len(records)} enregistrements bruts)\n")

    for cas in args.cas:
        unit, _, jour = cas.partition("@")
        t = datetime.fromisoformat(jour).replace(hour=12, tzinfo=timezone.utc)
        lignes = []
        for r, v in zip(records, verdict):
            if str(r.get("unit_name", "")).strip() != unit:
                continue
            b = convert.parse_dt(str(r.get("outage_begin_dt_utc", "")))
            e = convert.parse_dt(str(r.get("outage_end_dt_utc", "")))
            if b and e and b <= t <= e:
                lignes.append((r, v))
        print(f"=== {unit} le {jour} : {len(lignes)} publication(s) brute(s) couvrent cette date")
        for r, v in sorted(lignes, key=lambda x: str(x[0].get("publication_id"))):
            print(f"  {r.get('publication_id')}  v{r.get('version')}  publiée {str(r.get('publication_dt_utc', ''))[:10]}"
                  f"  statut « {r.get('outage_status')} »  type {r.get('outage_type')}"
                  f"  {str(r.get('outage_begin_dt_utc'))[:16]} → {str(r.get('outage_end_dt_utc'))[:16]}"
                  f"  dispo {r.get('available_capacity_mw')}/{r.get('nominal_capacity_mw')} MW  →  {v}")
        if not lignes:
            print("  (aucune : l'arrêt n'est pas publié pour cette date dans le jeu brut)")
        print()

    # Vue d'ensemble
    print("=== Statuts rencontrés (tous enregistrements)")
    for s, n in Counter(str(r.get("outage_status", "")).strip() for r in records).most_common():
        exclu = s in convert.EXCLUDED_STATUSES or "annul" in s.lower()
        print(f"  {s!r:<22} {n:>6}  {'exclu par convert.py' if exclu else ''}")

    perdues = Counter()
    versions = defaultdict(list)
    for i, r in enumerate(records):
        pub = str(r.get("publication_id", "")).strip()
        if pub:
            versions[convert.cle_publication(pub, r.get("version"))[0]].append(i)
    for cle, (_, i) in best.items():
        raison = raison_exclusion(records[i])
        if raison and any(raison_exclusion(records[j]) is None for j in versions[cle] if j != i):
            perdues[raison] += 1
    print("\n=== Publications écartées alors qu'une version antérieure était active")
    print("    (la dernière version est exclue, donc tout l'arrêt disparaît)")
    for raison, n in perdues.most_common() or [("aucune", 0)]:
        print(f"  {raison:<45} {n}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

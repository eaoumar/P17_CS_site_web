"""
Met à jour toutes les données du site en une commande.

Étapes, dans cet ordre (chacune lit ce que la précédente a produit) :
  1. convert.py                  disponibilité EDF : events.json, units.json, donnees*.json
                                 (token EDF requis : api_config.json ou EDF_API_TOKEN)
  2. build_correspondance.py     noms des réacteurs entre les sources
  3. build_centrales_infos.py    fiche par réacteur : centrales_infos.json
  4. build_production.py         production RTE du Groupe 2 : production_*.json
                                 (CSV indiqué dans data_groupe1/chemins_locaux.json)

L'exécution s'arrête à la première étape en échec. Les fichiers déjà écrits par
les étapes précédentes restent en place : relancer après correction, ou les
remettre à l'état du dépôt avec git restore.

Lancement (depuis la racine du projet) :
  python data_groupe1/mettre_a_jour.py
Options :
  --csv CHEMIN         CSV de production à utiliser (au lieu de chemins_locaux.json)
  --sans-convert       ne relance pas convert.py (garde la disponibilité actuelle)
  --sans-production    ne relance pas build_production.py
  --indispo-csv CHEMIN indisponibilités lues dans ce CSV au lieu de l'API EDF, même
                       avec un token (convert.py et fiche des centrales). Sans l'option : clé
                       "indispo_csv" de data_groupe1/chemins_locaux.json. Sert pour le
                       CSV corrigé du dépôt Opendata-P28 (output/indisponibilites_nucleaire_final.csv)
                       tant qu'EDF n'a pas republié le jeu OpenData.

À la fin, la liste des fichiers modifiés est affichée : ce sont eux qu'il faut
commiter. Les gros fichiers d'entrée (CSV) ne sont jamais dans Git.
"""

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import chemins_locaux  # noqa: E402

SORTIES_CONVERT = [ROOT / "src" / "assets" / n
                   for n in ("events.json", "units.json", "donnees.json", "donnees_daily.json")]
FICHIERS_DONNEES = [
    "src/assets/events.json", "src/assets/units.json",
    "src/assets/donnees.json", "src/assets/donnees_daily.json",
    "src/assets/centrales_infos.json",
    "src/assets/production_horaire.json", "src/assets/production_journaliere.json",
    "data_groupe1/correspondance_reacteurs.csv",
]


def lancer(titre, commande):
    """Exécute une étape depuis la racine ; renvoie True si elle a réussi."""
    print(f"\n=== {titre} ===", flush=True)
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    debut = time.time()
    code = subprocess.call([sys.executable, *commande], cwd=ROOT, env=env)
    print(f"--- {titre} : {'OK' if code == 0 else f'ÉCHEC (code {code})'} "
          f"({time.time() - debut:.0f} s)", flush=True)
    return code == 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Met à jour toutes les données du site.")
    p.add_argument("--csv", type=Path, default=None)
    p.add_argument("--sans-convert", action="store_true")
    p.add_argument("--sans-production", action="store_true")
    p.add_argument("--indispo-csv", type=Path, default=None)
    args = p.parse_args(argv)

    chemin_indispo, origine_indispo = chemins_locaux.indispo_csv(args.indispo_csv)
    if chemin_indispo:
        if not chemin_indispo.exists():
            print(f"ERREUR : CSV d'indisponibilités introuvable : {chemin_indispo} ({origine_indispo}).",
                  file=sys.stderr)
            return 1
        os.environ["P17_INDISPO_CSV"] = str(chemin_indispo)  # transmis à convert.py et build_centrales_infos.py
        print(f"Indisponibilités : {chemin_indispo} ({origine_indispo}) ; l'API EDF n'est pas utilisée")
    else:
        print("Indisponibilités : API EDF si token, sinon donnees_edf.csv (aucun CSV dans --indispo-csv ni dans chemins_locaux.json)")

    # Vérifications avant les étapes longues
    if not args.sans_production:
        try:
            csv_prod, origine = chemins_locaux.production_csv(args.csv)
        except ValueError as exc:
            print(f"ERREUR : {exc}", file=sys.stderr)
            return 1
        if not csv_prod.exists():
            print(f"ERREUR : CSV de production introuvable : {csv_prod} ({origine}).\n"
                  "Indiquer son emplacement dans data_groupe1/chemins_locaux.json "
                  "(modèle : chemins_locaux.exemple.json), utiliser --csv, "
                  "ou --sans-production.", file=sys.stderr)
            return 1
        print(f"CSV de production : {csv_prod} ({origine})")

    etapes = []
    if not args.sans_convert:
        etapes.append(("1. Disponibilité EDF (convert.py)", ["convert.py"]))
    etapes += [
        ("2. Correspondance des réacteurs", ["data_groupe1/build_correspondance.py"]),
        ("3. Fiche des centrales", ["data_groupe1/build_centrales_infos.py"]),
    ]
    if not args.sans_production:
        etapes.append(("4. Production RTE", ["data_groupe1/build_production.py", "--csv", str(csv_prod)]))

    for titre, commande in etapes:
        avant = {f: f.stat().st_mtime if f.exists() else None for f in SORTIES_CONVERT}
        if not lancer(titre, commande):
            print("\nArrêt : corriger l'erreur ci-dessus puis relancer.", file=sys.stderr)
            return 1
        # convert.py se termine sans code d'erreur quand il ne trouve ni token ni CSV :
        # on vérifie qu'il a bien réécrit ses fichiers.
        if commande == ["convert.py"]:
            inchanges = [f.name for f in SORTIES_CONVERT
                         if not f.exists() or f.stat().st_mtime == avant[f]]
            if inchanges:
                print(f"\nArrêt : convert.py n'a pas réécrit {inchanges} "
                      "(token EDF absent ?). Voir ses messages ci-dessus.", file=sys.stderr)
                return 1

    print("\n=== Fichiers de données modifiés (à commiter) ===")
    r = subprocess.run(["git", "status", "--short", "--", *FICHIERS_DONNEES],
                       cwd=ROOT, capture_output=True, text=True)
    print(r.stdout.rstrip() or "aucun : les données étaient déjà à jour.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""
Chemins des gros fichiers de données propres à chaque ordinateur.

Les gros fichiers (ex. production_nucleaire.csv du Groupe 2, plusieurs centaines
de Mo) ne sont pas dans Git. Chacun indique où ils se trouvent sur son
ordinateur dans data_groupe1/chemins_locaux.json (non versionné, comme
api_config.json). Modèle : data_groupe1/chemins_locaux.exemple.json.

Ordre de priorité pour le CSV de production :
  1. l'option --csv passée au script ;
  2. la clé "production_csv" de chemins_locaux.json ;
  3. production_nucleaire.csv à la racine du projet.
"""

import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
FICHIER = HERE / "chemins_locaux.json"
EXEMPLE = HERE / "chemins_locaux.exemple.json"
CSV_PRODUCTION_DEFAUT = ROOT / "production_nucleaire.csv"


def lire():
    """Contenu de chemins_locaux.json, ou {} s'il n'existe pas."""
    if not FICHIER.exists():
        return {}
    try:
        with open(FICHIER, encoding="utf-8-sig") as f:
            d = json.load(f)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{FICHIER.name} n'est pas un JSON valide : {exc}") from exc
    if not isinstance(d, dict):
        raise ValueError(f"{FICHIER.name} doit contenir un objet JSON.")
    return d


def _chemin(valeur):
    """Chemin absolu, avec ~ et variables d'environnement développés."""
    p = Path(os.path.expandvars(os.path.expanduser(str(valeur))))
    return p if p.is_absolute() else (ROOT / p)


def production_csv(cli=None):
    """
    Renvoie (chemin, origine) du CSV de production, où origine décrit d'où vient
    le chemin ("option --csv", "chemins_locaux.json" ou "défaut").
    """
    if cli:
        return _chemin(cli), "option --csv"
    valeur = lire().get("production_csv")
    if valeur:
        return _chemin(valeur), FICHIER.name
    return CSV_PRODUCTION_DEFAUT, "défaut (racine du projet)"

"""
Script de conversion des données d'indisponibilité nucléaire.

Source des données (par ordre de priorité) :
  1. API EDF Open Data  — si un token est trouvé dans api_config.json
                          ou la variable d'environnement EDF_API_TOKEN.
  2. CSV local          — fichier donnees_edf.csv
                          (fallback si l'API est indisponible ou sans token).

Sorties : deux fichiers JSON au format attendu par l'application Angular :
  - donnees.json       : données HORAIRES (~2 derniers mois) → carte + histogramme
  - donnees_daily.json : données à MIDI   (~8 derniers mois) → listes déroulantes

Configuration du token API :
  Créer api_config.json à la racine du projet (non versionné) :
  { "token": "votre_token_base64_ici" }
  OU définir la variable d'environnement EDF_API_TOKEN.
"""

import csv
import json
import os
import re
import sys
import urllib.request
import urllib.parse
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo


# ─── Chemins des fichiers d'entrée et de sortie ───────────────────────────────

INPUT_FILE   = 'donnees_edf.csv'
output_main  = 'src/assets/donnees.json'
output_daily = 'src/assets/donnees_daily.json'


# ─── Plages de dates à générer ────────────────────────────────────────────────
# Les dates se calculent automatiquement à partir d'aujourd'hui.
# Modifier les constantes de durée (en jours) pour ajuster la fenêtre.

_today = date.today()

DATE_TO_DAILY   = _today
DATE_FROM_DAILY = _today - timedelta(days=240)   # ~8 mois en arrière

DATE_TO_MAIN    = _today
DATE_FROM_MAIN  = _today - timedelta(days=60)    # ~2 mois en arrière


# ─── Périodes d'exploitation ──────────────────────────────────────────────────
# Réacteurs mis en service ou arrêtés définitivement pendant la période des
# données. Hors de leur période, ils n'existent pas : aucun enregistrement dans
# donnees*.json, et les champs from/to de units.json font que le site ne les
# compte pas (sinon un réacteur sans déclaration est supposé à pleine puissance).
#   (première date incluse, date d'arrêt définitif) — AAAA-MM-JJ, None = pas de borne
PERIODES_EXPLOITATION = {
    # Décret n° 2020-129 du 18/02/2020 : arrêts définitifs le 22/02/2020 et le 30/06/2020
    'FESSENHEIM 1':  (None, '2020-02-22'),
    'FESSENHEIM 2':  (None, '2020-06-30'),
    # Premier raccordement au réseau le 21/12/2024 ; première déclaration le 18/12/2024
    'FLAMANVILLE 3': ('2024-12-18', None),
}


def en_exploitation(unit, jour):
    """True si le réacteur existe ce jour-là (date AAAA-MM-JJ)."""
    debut, fin = PERIODES_EXPLOITATION.get(unit, (None, None))
    return (debut is None or jour >= debut) and (fin is None or jour < fin)


# ─── Configuration de l'API EDF Open Data ────────────────────────────────────
# Dataset : "Indisponibilités des moyens de production de EDF SA"
# (accessible avec les identifiants fournis par EDF)

API_BASE       = "https://opendata.edf.fr/data-fair/api/v1"
API_DATASET_ID = "4wsb2p5ghkbutlyrnqjmgazo"
API_PAGE_SIZE  = 10000   # nombre max d'enregistrements par page


# ─── Coordonnées GPS des centrales ───────────────────────────────────────────
# Légèrement ajustées pour éviter les superpositions de marqueurs sur la carte.

GPS = {
    'BELLEVILLE':  {'lat': 47.5111, 'lon':  2.8733},
    'BLAYAIS':     {'lat': 45.1558, 'lon': -0.6906},
    'BUGEY':       {'lat': 45.7975, 'lon':  5.2700},
    'CATTENOM':    {'lat': 49.4025, 'lon':  6.2197},
    'CHINON':      {'lat': 47.2328, 'lon':  0.1731},
    'CHOOZ':       {'lat': 50.0908, 'lon':  4.7878},
    'CIVAUX':      {'lat': 46.4589, 'lon':  0.6544},
    'CRUAS':       {'lat': 44.6308, 'lon':  4.7589},
    'DAMPIERRE':   {'lat': 47.7347, 'lon':  2.5153},
    'FESSENHEIM':  {'lat': 47.9053, 'lon':  7.5631},
    'FLAMANVILLE': {'lat': 49.5353, 'lon': -1.8853},
    'GOLFECH':     {'lat': 44.1081, 'lon':  0.8467},
    'GRAVELINES':  {'lat': 50.9578, 'lon':  2.1353},
    'NOGENT':      {'lat': 48.5175, 'lon':  3.5194},
    'PALUEL':      {'lat': 49.8614, 'lon':  0.6333},
    'PENLY':       {'lat': 49.9758, 'lon':  1.2122},
    'ST ALBAN':    {'lat': 45.4061, 'lon':  4.7558},
    'ST LAURENT':  {'lat': 47.7194, 'lon':  1.5767},
    'TRICASTIN':   {'lat': 44.3317, 'lon':  4.7317},
}

# Statuts à exclure (publications annulées ou invalides)
# Statuts écartés. « Inactif » n'en fait plus partie (2026-12-07) : dans les
# données EDF, il marque un arrêt TERMINÉ, pas annulé. Exemple : DAMPIERRE 2,
# publication 00090891, v23 « Inactif » du 13/02 au 07/05/2026, alors que RTE
# mesure moins de 50 MW 82 jours sur 84. L'exclure faisait disparaître l'arrêt.
# « DISMISSED » reste exclu en attendant validation (cas de CRUAS 2 en 2026).
EXCLUDED_STATUSES = {'', 'DISMISSED'}

# Fuseau des champs « …_fuseau_horaire_europe_paris » de donnees*.json
PARIS = ZoneInfo('Europe/Paris')


# ─── Fonctions utilitaires ────────────────────────────────────────────────────

def parse_dt(s):
    """
    Convertit une chaîne de date en datetime UTC.
    Gère les formats ISO avec ou sans offset : '2025-08-01T14:00:00+02:00'
    Retourne None si la chaîne est vide ou non parsable.
    """
    if not s:
        return None
    base = s.strip()[:19]
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%dT%H:%M:%S'):
        try:
            return datetime.strptime(base, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def cle_publication(pub_id, version):
    """
    Clé de dédoublonnage d'une publication et rang de sa version.

    Dans les données EDF, le publication_id se termine par le numéro de version
    (…-00010073_001, …-00010073_002). Sans retirer ce suffixe, chaque version a
    une clé différente : toutes les versions d'un même arrêt sont gardées, et
    comme le site prend le minimum des événements qui couvrent un instant, une
    ancienne version périmée (arrêt depuis décalé ou raccourci) force la
    disponibilité à 0 pendant des semaines.

    L'identifiant n'a pas la même forme selon la source RTE d'où vient la ligne :
      xlsx 2015-2024 : -EDF-05470-EDF-T-00090867_008
      xlsx 2025      : EDF--05470_EDF_T_00223013_001
      API RTE (2026) : EC-EDF-05470-EDF-T-00090867  ou  EDF-05470_EDF_T_00270023
    Une déclaration commencée avant 2026 et mise à jour en 2026 apparaît sous deux
    formes : sans clé commune, sa vieille version xlsx resterait active à côté de
    la version API. La clé retire donc aussi le préfixe EC et les - et _
    (EDF05470EDFT00090867 pour les deux formes).

    Renvoie (clé, (version, suffixe)) : on garde la version la plus élevée, et le
    suffixe départage si le champ version est vide.
    """
    m = re.match(r"^(.*)_(\d{3})$", pub_id)
    base, suffixe = (m.group(1), int(m.group(2))) if m else (pub_id, 0)
    base = re.sub(r"[-_]", "", re.sub(r"^EC", "", base))
    try:
        ver = int(float(version or 0))
    except (ValueError, TypeError):
        ver = 0
    return base, (ver, suffixe)


def get_centrale(unit_name):
    """
    Extrait le nom de la centrale depuis le nom complet de l'unité.
    Exemples : 'BLAYAIS 3' → 'BLAYAIS',  'ST ALBAN 1' → 'ST ALBAN'
    """
    parts = unit_name.rsplit(' ', 1)
    if len(parts) == 2 and parts[1].isdigit():
        return parts[0]
    return unit_name


def gps_for(centrale):
    return GPS.get(centrale)


# ─── Chargement depuis l'API EDF Open Data ───────────────────────────────────

def get_api_token():
    """
    Charge le token d'authentification API depuis :
      1. La variable d'environnement EDF_API_TOKEN
      2. Le fichier local api_config.json  (non versionné sur Git)
    Retourne None si aucun token n'est trouvé.
    """
    token = os.environ.get("EDF_API_TOKEN")
    if token:
        return token
    try:
        with open("api_config.json", encoding="utf-8") as f:
            return json.load(f).get("token")
    except (FileNotFoundError, KeyError, json.JSONDecodeError):
        return None


def fetch_outages_raw(api_token):
    """
    Télécharge tous les enregistrements bruts du dataset d'indisponibilités
    (tous les champs, toutes les versions, sans filtrage).
    Pagination par curseur _i, header x-apiKey.
    """
    all_records = []
    after       = None

    print("  Connexion a l'API EDF Open Data...")
    while True:
        params: dict = {"size": API_PAGE_SIZE}
        if after is not None:
            params["after"] = after

        url = f"{API_BASE}/datasets/{API_DATASET_ID}/lines?{urllib.parse.urlencode(params)}"
        req = urllib.request.Request(url, headers={"x-apiKey": api_token})

        with urllib.request.urlopen(req) as resp:
            data = json.loads(resp.read().decode("utf-8"))

        results = data.get("results", [])
        all_records.extend(results)
        total = data.get("total", 0)
        print(f"    {len(all_records)}/{total} enregistrements recuperes...")

        if not results or len(results) < API_PAGE_SIZE:
            break

        after = results[-1].get("_i")

    return all_records


def load_outages_from_api(api_token):
    """
    Récupère toutes les indisponibilités nucléaires depuis l'API EDF.
    Retourne (outages, units_info) dans le même format que load_outages().
    """
    all_records = fetch_outages_raw(api_token)

    # Déduplication : une seule version (la plus récente) par publication,
    # publication_id sans son suffixe de version _NNN (voir cle_publication).
    best = {}
    units_info = {}

    for r in all_records:
        pub_id = str(r.get("publication_id", "")).strip()
        if not pub_id:
            continue

        cle, rang = cle_publication(pub_id, r.get("version"))

        unit_name = str(r.get("unit_name", "")).strip()
        if unit_name:
            try:
                nom = float(r.get("nominal_capacity_mw") or 0)
                if nom > 0:
                    units_info[unit_name] = max(units_info.get(unit_name, 0), nom)
            except (ValueError, TypeError):
                pass

        if rang > best.get(cle, {}).get("_rang", (-1, -1)):
            best[cle] = {**r, "_rang": rang}
    print(f"  {len(all_records)} enregistrements bruts -> {len(best)} publications (dernière version)")

    outages = []
    for r in best.values():
        status = str(r.get("outage_status", "")).strip()
        if status in EXCLUDED_STATUSES or "annul" in status.lower():
            continue

        unit_name = str(r.get("unit_name", "")).strip()
        if not unit_name:
            continue

        begin = parse_dt(str(r.get("outage_begin_dt_utc", "")))
        end   = parse_dt(str(r.get("outage_end_dt_utc",   "")))
        if not begin or not end or end <= begin:
            continue

        try:
            nom_record = float(r.get("nominal_capacity_mw") or 0)
        except (ValueError, TypeError):
            nom_record = 0.0

        if nom_record == 0:
            continue

        try:
            avail = float(r.get("available_capacity_mw") or 0)
        except (ValueError, TypeError):
            avail = 0.0

        outages.append({"unit": unit_name, "begin": begin, "end": end, "available": avail})

    return outages, units_info


# ─── Chargement depuis le CSV local (fallback) ───────────────────────────────

def load_outages(csv_path):
    """
    Lit le CSV d'indisponibilités et retourne outages + units_info.
    Utilisé en fallback si l'API est indisponible ou sans token.

    Le CSV contient des publications versionnées : on ne garde que
    la dernière version de chaque publication (voir cle_publication).
    """
    best      = {}
    units_info = {}

    try:
        f = open(csv_path, encoding='utf-8-sig')
    except FileNotFoundError:
        f = open(csv_path, encoding='latin-1')

    with f:
        # Le CSV OpenData d'EDF est séparé par des virgules, celui du dépôt
        # Opendata-P28 (generate_csv_final.py) par des points-virgules.
        entete = f.readline()
        f.seek(0)
        sep = ';' if entete.count(';') > entete.count(',') else ','
        reader = csv.DictReader(f, delimiter=sep)
        for row in reader:
            pub_id = row.get('publication_id', '').strip()
            if not pub_id:
                continue
            cle, rang = cle_publication(pub_id, row.get('version'))

            unit_name = row.get('unit_name', '').strip()
            if unit_name:
                try:
                    nom = float(row.get('nominal capacity (MW)', 0) or 0)
                    if nom > 0:
                        units_info[unit_name] = max(units_info.get(unit_name, 0), nom)
                except (ValueError, TypeError):
                    pass

            if rang > best.get(cle, {}).get('_rang', (-1, -1)):
                best[cle] = {**row, '_rang': rang}

    outages = []
    for row in best.values():
        status = row.get('outage_status', '').strip()
        if status in EXCLUDED_STATUSES or 'annul' in status.lower():
            continue
        unit_name = row.get('unit_name', '').strip()
        if not unit_name:
            continue
        begin = parse_dt(row.get('outage_begin_dt (UTC)', ''))
        end   = parse_dt(row.get('outage_end_dt (UTC)',   ''))
        if not begin or not end or end <= begin:
            continue
        try:
            avail = float(row.get('available capacity (MW)', 0) or 0)
        except (ValueError, TypeError):
            avail = 0.0
        outages.append({'unit': unit_name, 'begin': begin, 'end': end, 'available': avail})

    return outages, units_info


# ─── Construction des séries temporelles ─────────────────────────────────────

def build_records(outages, units_info, date_from, date_to, hours_per_day):
    """
    Génère la liste de tous les enregistrements pour la plage de dates demandée.

    Pour chaque point temporel (date × heure × réacteur) :
      - Si un événement d'indisponibilité couvre ce moment → puissance = min(événements).
      - Sinon → puissance = puissance nominale (réacteur à pleine capacité).
    """
    by_unit  = defaultdict(list)
    for o in outages:
        by_unit[o['unit']].append(o)

    all_units = sorted(set(units_info) | {o['unit'] for o in outages})

    records = []
    current = date_from

    while current <= date_to:
        for hour in hours_per_day:
            # L'heure demandée est une heure de Paris (comme l'indique le nom du
            # champ) ; les événements sont en UTC, la comparaison reste correcte.
            ts     = datetime(current.year, current.month, current.day, hour, 0, 0,
                              tzinfo=PARIS)
            dt_str = f"{current.isoformat()}T{hour:02d}:00:00"

            for unit in all_units:
                nominal = units_info.get(unit, 0)
                if nominal <= 0 or not en_exploitation(unit, current.isoformat()):
                    continue

                covering  = [o for o in by_unit[unit] if o['begin'] <= ts <= o['end']]
                available = min(o['available'] for o in covering) if covering else nominal
                centrale  = get_centrale(unit)

                records.append({
                    'date_et_heure_fuseau_horaire_europe_paris': dt_str,
                    'heure_fuseau_horaire_europe_paris':         hour,
                    'centrale':                                  centrale,
                    'tranche':                                   unit,
                    'puissance_disponible':                      available,
                    'point_gps_modifie_pour_afficher_la_carte_opendata': gps_for(centrale),
                })

        current += timedelta(days=1)

    return records


def periode_json(unit):
    """Champs from/to de units.json (minuit, heure de Paris, en UTC), absents si pas de borne."""
    res = {}
    for cle, jour in zip(('from', 'to'), PERIODES_EXPLOITATION.get(unit, (None, None))):
        if jour:
            d = datetime.fromisoformat(jour).replace(tzinfo=PARIS)
            res[cle] = d.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    return res


# ─── Écriture du fichier JSON ─────────────────────────────────────────────────

def write_json(records, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, mode='w', encoding='utf-8') as f:
        json.dump(records, f, ensure_ascii=False, separators=(',', ':'))


# ─── Point d'entrée principal ─────────────────────────────────────────────────

def main():
    # 1. Chargement des données. Ordre de priorité :
    #    a) CSV imposé : option --indispo-csv de data_groupe1/mettre_a_jour.py
    #       (variable P17_INDISPO_CSV) ou clé "indispo_csv" de
    #       data_groupe1/chemins_locaux.json, même si un token existe. Sert à utiliser
    #       le CSV corrigé du dépôt Opendata-P28 tant qu'EDF ne l'a pas republié ;
    #    b) API EDF si token disponible ; c) CSV local donnees_edf.csv.
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data_groupe1'))
    import chemins_locaux
    csv_impose, origine = chemins_locaux.indispo_csv()
    token = None if csv_impose else get_api_token()

    if csv_impose:
        print(f"CSV imposé ({origine}) — chargement depuis {csv_impose} ...")
        try:
            outages, units_info = load_outages(csv_impose)
        except FileNotFoundError:
            print(f"  Fichier introuvable : {csv_impose}")
            return
    elif token:
        print("Token API trouvé — chargement depuis l'API EDF Open Data...")
        try:
            outages, units_info = load_outages_from_api(token)
        except Exception as e:
            print(f"  Erreur API : {e}")
            print("  Bascule sur le CSV local...")
            try:
                outages, units_info = load_outages(INPUT_FILE)
            except FileNotFoundError:
                print(f"  Fichier CSV introuvable : {INPUT_FILE}")
                return
    else:
        print(f"Aucun token API — chargement depuis {INPUT_FILE} ...")
        print("  (Pour utiliser l'API : créer api_config.json avec {'token': '...'})")
        try:
            outages, units_info = load_outages(INPUT_FILE)
        except FileNotFoundError:
            print(f"  Fichier introuvable : {INPUT_FILE}")
            print("  → Créez api_config.json ou déposez le CSV à la racine du projet.")
            return

    print(f"  {len(outages)} événements actifs — {len(units_info)} unités")
    print(f"  Periode donnees_daily : {DATE_FROM_DAILY} -> {DATE_TO_DAILY}")
    print(f"  Periode donnees.json  : {DATE_FROM_MAIN}  -> {DATE_TO_MAIN}")

    # 2. Génération de donnees_daily.json (midi, longue période)
    print(f"\nGénération de {output_daily}...")
    daily = build_records(outages, units_info, DATE_FROM_DAILY, DATE_TO_DAILY, [12])
    write_json(daily, output_daily)
    print(f"  OK — {len(daily):,} enregistrements")

    # 3. Génération de donnees.json (horaire, période courte)
    print(f"\nGénération de {output_main}...")
    main_recs = build_records(outages, units_info, DATE_FROM_MAIN, DATE_TO_MAIN, list(range(24)))
    write_json(main_recs, output_main)
    print(f"  OK — {len(main_recs):,} enregistrements")

    # 4. events.json — événements bruts pour calcul côté navigateur.
    # Dates en UTC avec le suffixe Z : sans lui, le navigateur les lirait comme
    # des heures locales et décalerait chaque arrêt d'1 h (hiver) ou 2 h (été).
    events_export = [
        {'u': o['unit'],
         'b': o['begin'].strftime('%Y-%m-%dT%H:%M:%SZ'),
         'e': o['end'].strftime('%Y-%m-%dT%H:%M:%SZ'),
         'a': o['available']}
        for o in outages
    ]
    write_json(events_export, 'src/assets/events.json')
    print(f"\nGénération de src/assets/events.json...")
    print(f"  OK — {len(events_export):,} événements")

    # 5. units.json — réacteurs avec puissance nominale et coordonnées GPS
    units_export = sorted(
        [{'unit': unit, 'centrale': get_centrale(unit), 'nominal': nominal, 'gps': gps_for(get_centrale(unit)),
          **periode_json(unit)}
         for unit, nominal in units_info.items()
         if gps_for(get_centrale(unit))],
        key=lambda x: (x['centrale'], x['unit'])
    )
    write_json(units_export, 'src/assets/units.json')
    print(f"Génération de src/assets/units.json...")
    print(f"  OK — {len(units_export):,} unités")


if __name__ == '__main__':
    main()

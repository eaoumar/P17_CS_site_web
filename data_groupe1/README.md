# data_groupe1 — Fiche centrale / réacteur (Groupe 1, P17)

Ces scripts produisent `src/assets/centrales_infos.json`. Le panneau centrale du site lit ce fichier pour afficher une fiche par centrale et par réacteur.

Trois règles s'appliquent :
- aucune valeur n'est affichée sans sa source ;
- une valeur manquante vaut `null` dans le JSON et s'affiche « Non disponible » sur le site, jamais 0 ni une case vide ;
- on ne touche pas à la courbe de production de l'histogramme (Groupe 2, tâche T2.3). On prépare seulement la lecture de leurs fichiers pour la carte, le panneau et la fiche (voir « Production réelle RTE »).

## Commandes

Depuis la racine du projet, avec Python 3, `pandas`, `requests` et `tzdata` (`pip install pandas requests tzdata` ; `tzdata` est indispensable sous Windows).

### Tout mettre à jour en une commande

```bash
python data_groupe1/mettre_a_jour.py
```

La commande enchaîne quatre étapes, dans l'ordre, et s'arrête à la première qui échoue :

1. `convert.py` : la disponibilité EDF (`events.json`, `units.json`, `donnees*.json`). Elle demande le token EDF, dans `api_config.json` ou `EDF_API_TOKEN`.
2. `build_correspondance.py` : la table des noms de réacteurs.
3. `build_centrales_infos.py` : la fiche par réacteur (`centrales_infos.json`).
4. `build_production.py` : la production RTE du Groupe 2 (`production_horaire.json`, `production_journaliere.json`, et la production annuelle dans la fiche).

À la fin, la commande affiche les fichiers de données modifiés : ce sont eux qu'il faut commiter. Toute l'exécution prend environ 2 minutes.

Options :
- `--sans-convert` : garde la disponibilité actuelle ;
- `--sans-production` : n'utilise pas de CSV ;
- `--csv CHEMIN` : utilise ce CSV plutôt que celui de `chemins_locaux.json` ;
- `--indispo-csv CHEMIN` : lit les indisponibilités dans ce CSV au lieu de l'API EDF, même si un token existe (étapes 1 et 3). Sans cette option, la clé `indispo_csv` de `chemins_locaux.json` est utilisée si elle existe.

### Indisponibilités : CSV corrigé d'Opendata-P28 (depuis le 14/12/2026)

Le jeu OpenData d'EDF est le CSV construit par le projet au semestre 6 (dépôt [Opendata-P28](https://github.com/Bsbechir/Opendata-P28/tree/groupe-a-data), `output/indisponibilites_nucleaire_final.csv`). La version publiée en mai 2026 perdait les prolongations d'arrêt : son dédoublonnage gardait la première version de chaque arrêt au lieu de la dernière. Bechir l'a corrigé le 11/12/2026 (commit `d0d1bae`). En attendant qu'EDF republie le jeu, le site utilise ce CSV corrigé :

Indiquer une fois son emplacement dans `chemins_locaux.json` (clé `indispo_csv`, voir plus bas), puis lancer `python data_groupe1/mettre_a_jour.py` comme d'habitude. On peut aussi le passer ponctuellement :

```bash
python data_groupe1/mettre_a_jour.py --indispo-csv CHEMIN/indisponibilites_nucleaire_final.csv
```

Le séparateur `;` de ce CSV est reconnu automatiquement. Sans `indispo_csv` ni `--indispo-csv`, un token EDF remettrait les données de mai. `convert.py` et `build_centrales_infos.py` lancés seuls lisent aussi la clé `indispo_csv`. Effet mesuré au pas journalier, sur 247 894 jours-réacteur de 2015 à 2026 :

| Écart avec la production RTE | Jeu OpenData de mai | CSV corrigé |
|---|---|---|
| Disponibilité déclarée 0, production > 100 MW | 2,65 % | 0,41 % |
| Aucun arrêt déclaré, production < 50 MW | 10,06 % | 0,20 % |

Quand EDF aura republié le jeu corrigé, supprimer la clé `indispo_csv` de `chemins_locaux.json`, puis mettre à jour les textes « À propos » (`ABOUT_S3_P2`, `ABOUT_S4_P1` dans `src/assets/i18n/`).

### Emplacement des CSV locaux (`chemins_locaux.json`)

Le CSV du Groupe 2 (`production_nucleaire.csv`, plus de 200 Mo) **n'est pas dans Git**. Le site n'en a pas besoin : il lit les JSON qu'on en tire, qui pèsent environ 1,4 Mo. Ils doivent en revanche être dans Git, car Vercel ne lance pas Python.

Chaque membre de l'équipe indique une seule fois où se trouve le CSV sur son ordinateur :

1. copier `data_groupe1/chemins_locaux.exemple.json` en `data_groupe1/chemins_locaux.json` ;
2. y mettre ses propres chemins, avec des `/` :

```json
{
  "production_csv": "C:/Users/.../production_nucleaire.csv",
  "indispo_csv": "C:/Users/.../indisponibilites_nucleaire_final.csv"
}
```

`indispo_csv` est le CSV corrigé d'Opendata-P28 : tant qu'il est indiqué, l'API EDF n'est pas utilisée pour les indisponibilités.

`chemins_locaux.json` n'est pas versionné, comme `api_config.json`. Quand le Groupe 2 livre un nouveau CSV, il suffit de remplacer le fichier au même endroit, ou de changer le chemin, puis de relancer `mettre_a_jour.py`.

Le CSV est cherché dans cet ordre :
1. l'option `--csv` ;
2. la clé `production_csv` de `chemins_locaux.json` ;
3. `production_nucleaire.csv` à la racine du projet.

### Scripts un par un

```bash
python convert.py                             # → disponibilité EDF (src/assets/)
python data_groupe1/build_correspondance.py   # → data_groupe1/correspondance_reacteurs.csv
python data_groupe1/build_centrales_infos.py  # → src/assets/centrales_infos.json
python data_groupe1/build_production.py       # → production RTE (CSV de chemins_locaux.json)
```

L'ordre compte : chaque script lit ce que le précédent a produit. `build_correspondance.py` conserve les noms RTE déjà renseignés dans la colonne `nom_rte_production`, et `build_centrales_infos.py` conserve la production annuelle déjà écrite.

Chaque téléchargement est enregistré dans `data_groupe1/cache/`, qui n'est pas versionné. Si l'API EDF est inaccessible, le script s'arrête avec une erreur et ne modifie pas `centrales_infos.json`.

## Fichiers

| Fichier | Rôle |
|---|---|
| `sources_edf.py` | Accès aux sources. `get_caracteristiques_centrales()` lit l'API publique et gère la pagination et le cache. `get_outages()` lit les indisponibilités : par l'API avec le token (`fetch_outages_raw` de `convert.py`), sinon par `donnees_edf.csv`, sinon elle s'arrête avec une erreur claire. Elle renvoie les événements filtrés, la source utilisée et la date de récupération. |
| `build_correspondance.py` | Rapproche les noms de réacteurs entre `units.json` et l'OpenData EDF, avec une normalisation automatique et un dictionnaire de corrections manuelles. |
| `correspondance_reacteurs.csv` | Table de correspondance, 59 lignes. |
| `build_centrales_infos.py` | Construit le JSON, signale les écarts de puissance et prévoit l'emplacement des indicateurs d'arrêts. Garde la production annuelle déjà écrite par `build_production.py`. |
| `build_production.py` | Lit `production_nucleaire.csv` (Groupe 2) et produit les fichiers de production du site, plus la production annuelle de la fiche. Voir « Production réelle RTE ». |
| `diagnostic_indisponibilites.py` | Pour un réacteur et une date, liste les publications brutes EDF qui couvrent la date et dit si `convert.py` les garde, les remplace par une version plus récente ou les exclut (statut, puissance nominale nulle, dates). Voir « Arrêts absents d'events.json ». |

### Correspondance des noms

Colonnes de `correspondance_reacteurs.csv` :

- `centrale`, `tranche`, `nom_units_json` : noms utilisés par le site, issus de `units.json`.
- `nom_edf_opendata` : champ `tranche` du jeu OpenData EDF. Il est vide pour FESSENHEIM 1 et 2, qui sont absents de ce jeu. Leurs caractéristiques viennent de `sources/reacteurs_arretes.json`.
- `unit_name_api_indispo` : champ `unit_name` de l'API indisponibilités. Vérifié le 2026-11-16 : les 59 noms sont identiques à `nom_units_json`. Le script refait cette vérification à chaque exécution quand le token est disponible.
- `nom_rte_production` : vide, à remplir avec le Groupe 2. `build_production.py --maj-correspondance` la remplit avec les rapprochements trouvés ; une valeur saisie à la main est prioritaire.

Les corrections manuelles traitent la lettre de site que seule l'OpenData EDF utilise : `CHINON B n`, `CHOOZ B n` et `ST-LAURENT B n`. Tout le reste se rapproche automatiquement : majuscules, accents retirés, tirets remplacés par des espaces, articles du type « (LE) » retirés.

## Format de `src/assets/centrales_infos.json`

Il y a une clé par réacteur, qui reprend exactement le nom de `units.json`. Une clé spéciale `_centrales` regroupe les totaux par centrale.

```json
{
  "GRAVELINES 1": {
    "centrale": "GRAVELINES",
    "puissance_installee_mw": 910,
    "puissance_min_conception_mw": 180,
    "date_mise_en_service": "1980-11-25",
    "reserve_secondaire_max_mw": 40,
    "palier": "REP 900",
    "commune": "Gravelines",
    "departement": "NORD",
    "region": "HAUTS-DE-FRANCE",
    "co2_t_par_an": null,
    "arrets_par_an": null,
    "jours_arret": null,
    "sources": {
      "caracteristiques": "OpenData EDF — Centrales de production nucléaire d'EDF SA (https://opendata.edf.fr/datasets/centrales-de-production-nucleaire-edf), récupéré le AAAA-MM-JJ",
      "indicateurs": null
    }
  },
  "_centrales": {
    "GRAVELINES": {
      "nb_tranches": 6,
      "puissance_installee_mw": 5520,
      "premiere_mise_en_service": "1980-11-25",
      "reserve_secondaire_max_mw": 240,
      "sources": {
        "nb_tranches": "src/assets/units.json",
        "caracteristiques": "Calculé à partir de : OpenData EDF — …"
      }
    }
  }
}
```

### Source de chaque champ

Champs par réacteur :

| Champ JSON | Source | Champ d'origine / calcul |
|---|---|---|
| `centrale` | `src/assets/units.json` | `centrale` |
| `puissance_installee_mw` | OpenData EDF, centrales nucléaires | `puissance_installee` (MW) |
| `puissance_min_conception_mw` | OpenData EDF | `puissance_minimum_de_conception` (MW) |
| `date_mise_en_service` | OpenData EDF | `date_de_mise_en_service_industrielle`, et uniquement elle |
| `reserve_secondaire_max_mw` | OpenData EDF | `_reserves_secondaires-par-tranche.reserve_secondaire_maximale`, en MW supposés (voir questions ouvertes) |
| `palier` | OpenData EDF | Tiré de `sous_filiere` : « Réacteur à eau pressurisée (REP) 900 » devient « REP 900 » |
| `commune`, `departement`, `region` | OpenData EDF | Mêmes noms de champs |
| `co2_t_par_an` | À définir | `null` pour l'instant |
| `arrets_par_an` | API indisponibilités EDF (token) | `{"2024": 3, …}` : nombre d'arrêts ayant au moins une partie dans l'année (voir la méthode plus bas) |
| `jours_arret` | API indisponibilités EDF | `{"2024": {"planned": 80.0, "fortuitous": 1.0, "total": 81.0}, …}` |
| `planifie_futur` | API indisponibilités EDF | Arrêts publiés à venir : `[{"type", "debut", "fin", "jours"}]` |
| `statut` | Calculé | `"arrêté définitivement"` si `date_arret_definitif` est renseignée, sinon `"en service"` |
| `date_arret_definitif` | `sources/reacteurs_arretes.json` (décret) | Date de l'arrêt définitif, `null` pour les réacteurs en service |
| `sources.arret_definitif` | | Source de la date d'arrêt (décret), `null` pour les réacteurs en service |
| `sources.indicateurs` | | « Calcul P17 à partir des indisponibilités EDF (… — URL), récupéré le AAAA-MM-JJ » |

La clé `_meta_indicateurs` décrit le calcul. Elle contient :
- la date du calcul ;
- la date de la dernière publication de l'API ;
- le mode de dédoublonnage ;
- le nombre d'événements ;
- les définitions des indicateurs.

### Méthode de calcul des indicateurs d'arrêts

1. **Filtrage**, comme dans `convert.py` :
   - on garde la dernière version de chaque publication ;
   - on exclut les statuts `''` et `DISMISSED`, ainsi que tout statut contenant « annul ». Depuis le 2026-12-07, `Inactif` est gardé : il marque un arrêt terminé (voir « Arrêts absents d'events.json ») ;
   - on exclut aussi les dates invalides et les puissances nominales nulles.
2. **Dédoublonnage des versions :** dans l'API, le `publication_id` se termine par `_NNN`, qui est le numéro de version (`…00010073_001`, `…00010073_002`). `get_outages()` dédoublonne donc sur l'identifiant sans ce suffixe (`dedup="base_id"`, le mode par défaut). Le mode `dedup="publication_id"` reproduit l'ancien `convert.py`. Depuis le 2026-12-07, `convert.py` dédoublonne lui aussi sans le suffixe (fonction `cle_publication`). Résultats au 2026-11-16 :
   - 15 166 enregistrements bruts ;
   - 14 852 événements en mode `publication_id`, comme l'ancien `convert.py` (c'est le `events.json` actuel) ;
   - 12 071 événements en mode `base_id`, qui est le mode utilisé.
3. **Arrêt :** une indisponibilité **totale**, c'est-à-dire une puissance disponible de 0 MW. Les réductions partielles ne sont pas comptées. Le seuil se règle avec `SEUIL_ARRET_MW`.
4. **Chevauchements :** les arrêts d'un même réacteur qui se chevauchent ou se touchent sont fusionnés. Quand un arrêt `planned` et un arrêt `fortuitous` se chevauchent, les jours communs sont comptés en `planned`. On a donc toujours `planned + fortuitous = total`.
5. **Découpage par année :** au 1er janvier à 00:00, heure de Paris. Un arrêt à cheval sur deux années compte une fois dans chacune.
6. **Passé et futur :** ce qui précède la date de calcul va dans les années. La suite va dans `planifie_futur`.
7. **Années couvertes :** de 2015 jusqu'à l'année en cours, qui est partielle. Les premières publications datent du 2014-12-16. Un réacteur récent commence à l'année de sa première indisponibilité (FLAMANVILLE 3 : 2024).
8. **Arrêt définitif :** une indisponibilité qui se termine après 2090 est traitée comme une mise à l'arrêt définitive. C'est le cas de Fessenheim, dont la fin est publiée au 2099-12-31. Le calcul s'arrête à cette date, sans arrêt futur ni année ultérieure. Le script compare cette date à `date_arret_definitif` (fichier des réacteurs arrêtés) et affiche un avertissement si elles diffèrent. Au 2026-11-16, elles concordent : 2020-02-22 et 2020-06-30.

### Réacteurs arrêtés absents de l'OpenData EDF (`sources/reacteurs_arretes.json`)

Le jeu OpenData EDF ne contient que les réacteurs en service. Pour FESSENHEIM 1 et 2, les caractéristiques viennent d'un fichier **saisi à la main et versionné**, `data_groupe1/sources/reacteurs_arretes.json`. Sa clé `_sources` contient la source de chaque type de valeur.

- **Utilisation :** le fichier ne sert que pour les réacteurs **absents** de l'OpenData EDF, et ne remplit que les champs encore vides. Une valeur EDF n'est jamais écrasée.
- **Sources :**
  - caractéristiques : AIEA, Power Reactor Information System (PRIS). C'est la source citée dans `sources.caracteristiques` de ces réacteurs ;
  - date d'arrêt définitif : décret n° 2020-129 du 18 février 2020 (Légifrance), cité dans `sources.arret_definitif`.
- **Champs restés `null` :** `puissance_min_conception_mw` et `reserve_secondaire_max_mw`, faute de source.
- **Définition des dates :**
  - `date_mise_en_service` désigne, pour les réacteurs EDF, la **date de mise en service industrielle**. Pour les réacteurs du fichier, c'est la **date de mise en service commerciale** de PRIS (*commercial operation*). Ces deux notions sont proches mais ne viennent pas de la même source, et le panneau les affiche sous le même libellé.
  - `date_arret_definitif` est la date d'arrêt définitif retenue par le décret : 22/02/2020 pour le réacteur 1, 30/06/2020 pour le réacteur 2.
- **Palier :** il est écrit « REP 900 (CP0) », plus précis que le « REP 900 » tiré des données EDF.
- **Vérification au 2026-11-16 :**
  - le décret et ses deux dates sont confirmés sur Légifrance ;
  - les liens PRIS `ReactorDetails.aspx?current=163/164` redirigent vers l'accueil du nouveau site PRIS, qui ne se lit qu'en JavaScript. Les valeurs ont été recoupées avec la base de la World Nuclear Association, qui cite PRIS : 880 MWe nets, mise en service commerciale le 1978-01-01 et le 1978-04-01.
9. **Contrôle :** si un total annuel dépasse la durée de l'année (365 ou 366 jours), le script s'arrête sans écrire le fichier.

Champs de `_centrales` :

| Champ | Calcul |
|---|---|
| `nb_tranches` | Nombre de réacteurs de la centrale dans `units.json` |
| `puissance_installee_mw`, `reserve_secondaire_max_mw` | Somme sur les tranches, à condition que toutes soient connues. Sinon `null`, sans total partiel. |
| `premiere_mise_en_service` | Date la plus ancienne des tranches, à condition que toutes soient connues. Sinon `null`. |

### Valeurs `null` connues (état au 2026-11-16)

- **FESSENHEIM 1 et 2 :** `puissance_min_conception_mw` et `reserve_secondaire_max_mw` sont `null`. Les autres caractéristiques viennent du fichier des réacteurs arrêtés (PRIS). Côté `_centrales.FESSENHEIM`, la puissance installée (1 760 MW) et la première mise en service (1978-01-01) sont renseignées, mais la réserve secondaire reste `null`.
- **FLAMANVILLE 3 :** `puissance_min_conception_mw` et `reserve_secondaire_max_mw` sont `null`, car le jeu EDF ne les renseigne pas. Par conséquent, `_centrales.FLAMANVILLE.reserve_secondaire_max_mw` est aussi `null`.
- **Tous les réacteurs :** `co2_t_par_an` est `null`.
- **Indicateurs d'arrêts :** ils sont calculés pour les 59 réacteurs. Une année hors de la plage couverte par un réacteur n'a pas de valeur, et le site affiche alors « Non disponible ».

### Écarts de puissance détectés

La puissance installée EDF diffère du nominal de `units.json` pour 10 réacteurs. Le script les liste à chaque exécution. La fiche affiche la valeur OpenData EDF, puisque c'est la source citée.

| Réacteur | OpenData EDF | units.json |
|---|---|---|
| BLAYAIS 2, BLAYAIS 3 | 942 | 910 |
| DAMPIERRE 2, DAMPIERRE 3 | 922 | 890 |
| GRAVELINES 4 | 942 | 910 |
| GRAVELINES 6 | 938 | 910 |
| TRICASTIN 2, TRICASTIN 4 | 947 | 915 |
| TRICASTIN 3 | 944 | 915 |
| FLAMANVILLE 3 | 1600 | 1620 |

## Production réelle RTE (Groupe 2)

Le Groupe 2 livre `production_nucleaire.csv` (livrable D2.2). `build_production.py` le transforme en fichiers que le site sait lire. Tant que ces fichiers n'existent pas, le site s'affiche exactement comme avant.

### Format attendu du CSV

| Colonne | Contenu |
|---|---|
| `unit_name` | Nom du groupe chez RTE (ex. `BUGEY 2`) |
| `datetime_utc` | Début du pas de temps en UTC (ex. `2025-01-01T00:00:00Z`) |
| `production_mw` | Production moyenne sur le pas de temps, en MW |

Le séparateur peut être `,` ou `;`. Le pas peut être de 15 min, 30 min ou 1 h : tout est ramené à une moyenne horaire. Un pas plus long qu'une heure est refusé. Le CSV n'est pas versionné (`.gitignore`), car il est trop lourd.

```csv
unit_name,datetime_utc,production_mw
BUGEY 2,2025-01-01T00:00:00Z,880.5
BUGEY 2,2025-01-01T01:00:00Z,881.0
```

### Rapprochement des noms

Pour chaque `unit_name`, dans cet ordre :
1. la colonne `nom_rte_production` de `correspondance_reacteurs.csv`, si elle est remplie ;
2. le nom de `units.json` ou le nom OpenData EDF, après la même normalisation que `build_correspondance.py` (`CHINON B 1` et `ST-LAURENT B 1` sont donc reconnus).

Les noms non rapprochés sont listés puis ignorés. Si deux noms RTE tombent sur le même réacteur, le script s'arrête sans rien écrire.

### Fichiers produits

| Fichier | Contenu | Utilisé par |
|---|---|---|
| `src/assets/production_horaire.json` | Un point par heure sur les 62 derniers jours du CSV (`--jours-horaire` pour changer) | Carte (info-bulle), panneau centrale |
| `src/assets/production_journaliere.json` | Moyenne par jour de Paris sur tout l'historique. `null` si moins de la moitié des heures du jour est connue | Dates plus anciennes que la fenêtre horaire |
| `src/assets/centrales_infos.json` | Ajout de `production_annuelle_mwh`, `production_couverture` et `sources.production` par réacteur, et d'une clé `_meta_production` | Bloc « Production annuelle (RTE) » de la fiche |

Format des deux premiers : `{"_meta": {…}, "debut_utc" (ou "debut"), "pas_s", "unites": {"BUGEY 2": [880, 881, null, …]}}`. Les valeurs sont des MW arrondis ; `null` veut dire « pas de donnée ». Ces fichiers doivent être versionnés, car Vercel ne lance pas Python.

### Calculs

- **Production annuelle :** somme des moyennes horaires de l'année de Paris, en MWh. C'est la valeur nette : les petites valeurs négatives (consommation des auxiliaires à l'arrêt) sont gardées.
- **Couverture :** heures connues / heures de service du réacteur dans l'année. Le service va de la première heure publiée par RTE (si elle est postérieure au début du fichier, comme pour FLAMANVILLE 3) jusqu'à la date d'arrêt définitif de la fiche (FESSENHEIM). Les heures hors service ne comptent donc pas comme manquantes. Le site affiche « N % des heures » sous 99,5 %, et choisit par défaut la dernière année couverte à 95 % au moins.
- **Affichage instantané :** valeur horaire si l'instant est dans la fenêtre horaire, sinon moyenne du jour (signalée « moyenne du jour »). Une valeur négative s'affiche 0.

### Contrôles signalés (données gardées)

- lignes illisibles et doublons (même réacteur, même instant : la dernière ligne est gardée) ;
- valeurs négatives ;
- production au-dessus de 110 % de la puissance nominale de `units.json`.

### Côté site (`dataset.service.ts`)

Le service expose de quoi brancher la courbe de l'histogramme (T2.3), avec les mêmes timestamps que les courbes de disponibilité :
- `hasProduction()` et `getProductionMeta()` ;
- `getProductionSnapshot(date, heure)` : production par réacteur à un instant ;
- `getProductionSeriesForTranches(tranches, du, au)` : séries par réacteur, `null` là où il n'y a pas de donnée ;
- `getTotalRealProductionSeries(du, au, centrale?)` : total du parc ou d'une centrale.

### État au 2026-12-07 (CSV livré par le Groupe 2)

- 5 937 966 lignes, pas horaire, du 2014-12-31 23:00 au 2026-12-02 22:00 (UTC), aucun doublon ni ligne illisible.
- Les 59 réacteurs sont rapprochés par leur nom exact : la colonne `nom_rte_production` est remplie.
- FESSENHEIM 1 et 2 s'arrêtent aux dates du décret. FLAMANVILLE 3 commence le 2024-09-01 ; son année 2024 est **négative** (−155 GWh) : c'est la consommation nette pendant les essais, gardée telle quelle.
- 2026 est partielle (92 % des heures), car les données s'arrêtent au 2 décembre.
- Totaux du parc par année civile UTC (TWh) : 2015 415,5 · 2016 381,1 · 2017 378,4 · 2018 386,7 · 2019 378,1 · 2020 333,4 · 2021 358,7 · 2022 271,9 · 2023 319,6 · 2024 359,4 · 2025 370,3. Ils sont proches des bilans annuels RTE.
- Valeurs négatives : 1 081 802 heures, médiane −16 MW, minimum −197 MW (réacteurs à l'arrêt). Affichées 0 sur le site.
- **Valeurs suspectes, gardées mais à remonter (T2.4) :** 182 heures au-dessus de 110 % du nominal. Elles viennent surtout de GRAVELINES 2 (139 h entre le 2018-06-05 et le 2018-10-15, jusqu'à 1 662 MW pour un réacteur de 910 MW) et de NOGENT 2 (28 h les 26 et 27/12/2018, jusqu'à 1 630 MW). Le reste est fait de pics isolés, dont un à la même heure sur 4 réacteurs (2023-01-08 05:00 UTC).

Le script et l'affichage avaient d'abord été testés avec un CSV synthétique, non versionné.

## Arrêts absents d'events.json (analyse du 2026-12-07)

En comparant la disponibilité du site à la production RTE (heure par heure, 2015 à 2026), on trouve deux anomalies.

- **Disponibilité à 0 alors que le réacteur produit (> 100 MW) :** 2,4 % des heures après la correction du dédoublonnage (11,9 % avant). Ce sont des arrêts programmés publiés des années à l'avance et jamais mis à jour (voir question 6).
- **Aucun arrêt déclaré alors que le réacteur ne produit pas (< 50 MW) :** 10,2 % des heures (8,4 % avant la correction du dédoublonnage). Répartition des heures :

| Type d'épisode | Part des heures | Lecture |
|---|---|---|
| Prolonge la fin d'un arrêt déclaré (à 2 h près) | 47 % | Arrêt prolongé dont la prolongation manque |
| Isolé, plus de 7 jours | 31 % | Arrêt long entièrement absent |
| Précède le début d'un arrêt déclaré (à 2 h près) | 16 % | Baisse avant l'arrêt, ou début déclaré trop tard |
| Isolé, 1 à 7 jours | 4 % | |
| Isolé, moins de 24 h | 2 % | |
| FLAMANVILLE 3 avant sa mise en service | 0,4 % | Normal |

Exemples d'arrêts longs absents, alors que la production RTE est nulle : PALUEL 2 (événement jusqu'au 2016-01-07, puis plus rien jusqu'en juillet 2018), FESSENHEIM 2 et PALUEL 2 du 2016-12-21 au 2017-10-28, FLAMANVILLE 1 et 2 du 2019-10-27 au 2020-06-19, CHOOZ 1 et CIVAUX 2 du 2022-10-30 au 2023-03-09. Plusieurs réacteurs ont exactement les mêmes bornes, ce qui fait penser à un traitement commun (filtre, publication groupée) plutôt qu'à des oublis isolés.

**Résultat du diagnostic** (`diagnostic_indisponibilites.py --api`, 15 166 enregistrements bruts, 2026-12-07) :

- **Cause principale : arrêts absents du jeu EDF.** Pour 7 cas sur 8 (PALUEL 2 et FESSENHEIM 2 en 2017, FLAMANVILLE 1 et 2 en 2020, CHOOZ 1 et GRAVELINES 1 en 2023, BUGEY 5 en 2016), aucune publication brute ne couvre la date. `convert.py` n'y est pour rien : c'est à signaler à EDF.
- **Hausse de 8,4 % à 10,2 % après le dédoublonnage :** une ancienne version couvrait parfois un arrêt réel par hasard. Exemple : CIVAUX 2, publication 00036358, la v15 (publiée le 2021-12-15) allait du 12/11/2022 au 06/04/2023, puis les v16 à v24 ont déplacé l'arrêt en 2024. RTE mesure moins de 50 MW 142 jours sur 146 sur la première période : l'arrêt de 2022-2023 a bien eu lieu, mais sans publication propre. Garder l'ancienne version n'est pas la bonne correction : c'est aussi un arrêt manquant chez EDF.
- **Statuts bruts :** Actif 14 983, Inactif 104, DISMISSED 66, Annulé 13. 12 publications étaient perdues parce que leur dernière version est exclue alors qu'une version antérieure était active (7 DISMISSED, 5 Inactif), surtout des modulations d'un jour.
- **« Inactif » = arrêt terminé.** DAMPIERRE 2, publication 00090891 : la v23 « Inactif » (publiée le 2026-05-07) va du 13/02 au 07/05/2026, et RTE mesure moins de 50 MW 82 jours sur 84. **`convert.py` garde maintenant ce statut**, avec les dates de la dernière version.
- **« DISMISSED » reste exclu, à valider.** CRUAS 2, publication 00090864 : la v6 « DISMISSED » va du 27/02 au 08/04/2026, et RTE mesure moins de 50 MW 29 jours sur 41. Ce statut pourrait donc parfois couvrir un arrêt réel.

## Questions ouvertes

1. **Unité de la réserve secondaire.** Le jeu EDF ne précise pas l'unité de `reserve_secondaire_maximale`. On suppose des MW, d'où le nom `reserve_secondaire_max_mw`. Il faut le confirmer dans la documentation du jeu ou auprès d'EDF avant de l'afficher avec une unité.
2. **CO2 par an :** il manque un facteur d'émission sourcé (gCO2/kWh, cycle de vie). La production annuelle est prête dans `production_annuelle_mwh` dès que le CSV du Groupe 2 est livré : CO2 = facteur × production.
3. **Écarts de puissance :** il faut choisir la valeur de référence pour le site entre OpenData EDF et le nominal de l'API indisponibilités.
4. **Fraîcheur de l'API :** au 2026-11-16, la dernière publication date du 2026-05-07. Les arrêts fortuits survenus depuis ne sont pas connus, donc 2026 est incomplète. À signaler sur le site ou à vérifier avec EDF.
5. **Définition d'un arrêt :** on compte aujourd'hui l'indisponibilité totale uniquement. Faut-il aussi compter les fortes réductions de puissance ?
6. **Versions dans `convert.py` : corrigé le 2026-12-07, à régénérer.** `convert.py` dédoublonnait sur le `publication_id` brut et gardait les anciennes versions des publications. Comme le site prend le minimum des événements qui couvrent un instant, une version périmée forçait la disponibilité à 0 : face à la production RTE, 12 % des heures de 2015 à 2026 étaient à 0 MW disponible avec plus de 100 MW produits, souvent pendant des mois (ex. FLAMANVILLE 1, mai à septembre 2021). `convert.py` garde maintenant la dernière version de chaque publication. **Il reste à relancer `python convert.py` avec la clé de l'API EDF** pour régénérer `events.json`, `donnees.json`, `donnees_daily.json` et `units.json`, puis à refaire la comparaison avec la production.
7. **Valeurs suspectes de production :** GRAVELINES 2 (été 2018) et NOGENT 2 (décembre 2018) dépassent largement leur nominal. À vérifier avec le Groupe 2, puis RTE (voir « État au 2026-12-07 »).
8. **Arrêts absents d'events.json :** environ 10 % des heures montrent un réacteur sans arrêt déclaré alors qu'il ne produit pas. Le diagnostic montre que ces arrêts manquent surtout dans le jeu EDF lui-même : à signaler à EDF (liste des cas dans « Arrêts absents d'events.json »). Côté `convert.py`, le statut « Inactif » est gardé depuis le 2026-12-07 ; il reste à décider pour « DISMISSED ».

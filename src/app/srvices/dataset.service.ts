// ============================================================
// dataset.service.ts
// Service Angular central pour l'accès aux données de disponibilité
// du parc nucléaire EDF.
//
// Rôle principal :
//   - Charger les deux fichiers JSON statiques (donnees.json et
//     donnees_daily.json) une seule fois au démarrage, puis partager
//     le résultat entre tous les composants via shareReplay(1).
//   - Exposer des méthodes de filtrage (par champ, par clause WHERE)
//     et de tri appliqués côté client, sans requête supplémentaire
//     au serveur.
//
// Pourquoi des fichiers JSON statiques ?
//   L'API temps-réel d'EDF nécessite une clé d'accès. En attendant
//   de l'obtenir, toutes les données sont pré-calculées par convert.py
//   et stockées dans assets/. Le service simule exactement la même
//   interface qu'un vrai appel API : les composants n'ont pas besoin
//   d'être modifiés quand on passera à l'API réelle.
// ============================================================

import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, combineLatest, of } from 'rxjs';
import { catchError, map, shareReplay } from 'rxjs/operators';

// ─── Types de la fiche centrale (assets/centrales_infos.json, Groupe 1) ──────
// Toute valeur inconnue vaut null dans le JSON : l'interface affiche alors
// « Non disponible », jamais 0.

/** Source d'un bloc de données, découpée pour l'affichage (lien + date). */
export interface SourceInfo {
  texte: string;        // texte complet tel qu'écrit dans le JSON
  url: string | null;   // page de la source (null si non trouvée dans le texte)
  date: string | null;  // date de récupération AAAA-MM-JJ (null si absente)
}

/** Indicateur annuel : { "2024": 3, ... }. null tant que non calculé. */
export type ParAnnee = Record<string, number | null> | null;

/** Jours d'arrêt d'une année, par type (planned + fortuitous = total). */
export interface JoursArret {
  planned: number | null;
  fortuitous: number | null;
  total: number | null;
}

/** Arrêt publié à venir. */
export interface ArretFutur {
  type: 'planned' | 'fortuitous';
  debut: string;
  fin: string;
  jours: number;
}

export interface FicheTranche {
  nom: string;          // nom du réacteur (identique à units.json)
  centrale: string;
  puissance_installee_mw: number | null;
  puissance_min_conception_mw: number | null;
  date_mise_en_service: string | null;
  reserve_secondaire_max_mw: number | null;
  palier: string | null;
  commune: string | null;
  departement: string | null;
  region: string | null;
  co2_t_par_an: number | null;
  arrets_par_an: ParAnnee;
  jours_arret: Record<string, JoursArret | null> | null;
  planifie_futur: ArretFutur[] | null;
  statut: 'en service' | 'arrêté définitivement' | null;
  date_arret_definitif: string | null;   // AAAA-MM-JJ, null si en service
  // Production réelle RTE (Groupe 2, ajoutée par build_production.py). Absente tant que le CSV n'est pas livré.
  production_annuelle_mwh?: ParAnnee;
  production_couverture?: ParAnnee;   // part des heures de l'année présentes (1 = année complète)
  sources: { caracteristiques: SourceInfo | null; arret_definitif: SourceInfo | null; indicateurs: SourceInfo | null;
             production?: SourceInfo | null };
}

export interface ResumeCentrale {
  nb_tranches: number | null;
  puissance_installee_mw: number | null;
  premiere_mise_en_service: string | null;
  reserve_secondaire_max_mw: number | null;
  sources: { nb_tranches: string | null; caracteristiques: SourceInfo | null };
}

/** Chiffres clés du parc (page pédagogique), voir getChiffresParc(). */
export interface ChiffresParc {
  reacteurs: number;               // réacteurs en service
  centrales: number;               // centrales ayant au moins un réacteur en service
  puissanceInstalleeMw: number;
  maintenant: { instant: string; disponibleMw: number; reacteursDisponibles: number };
  production: { instant: string; mw: number } | null;   // dernière heure mesurée par RTE
  dernierePublication: string | null;                    // dernière déclaration d'indisponibilité
}

/** Métadonnées du fichier (clé _meta). */
export interface MetaInfos {
  derniere_publication: string | null;  // dernière publication de l'API indisponibilités (AAAA-MM-JJ)
  genere_le: string | null;             // date de génération du fichier (ISO)
}

// ─── Production réelle RTE (Groupe 2) ────────────────────────────────────────
// Fichiers produits par data_groupe1/build_production.py à partir de
// production_nucleaire.csv. Tant qu'ils sont absents, toutes les méthodes de
// production renvoient « pas de donnée » et le site n'affiche rien de plus.

/** assets/production_horaire.json : un point par heure sur les derniers jours. */
export interface ProductionHoraireFichier {
  _meta: ProductionMeta;
  debut_utc: string;                              // première heure, ISO UTC
  pas_s: number;                                  // 3600
  unites: Record<string, (number | null)[]>;      // MW, null = heure sans donnée
}

/** assets/production_journaliere.json : moyenne par jour de Paris sur tout l'historique. */
export interface ProductionJournaliereFichier {
  _meta: ProductionMeta;
  debut: string;                                  // premier jour AAAA-MM-JJ (Paris)
  unites: Record<string, (number | null)[]>;      // MW moyens, null = jour incomplet
}

export interface ProductionMeta {
  source: string;
  genere_le: string;
  premiere_heure_utc: string;
  derniere_heure_utc: string;
}

/** Production d'un réacteur à un instant. resolution = 'jour' si seule la moyenne du jour existe. */
export interface ProductionPoint {
  mw: number;
  resolution: 'heure' | 'jour';
}

export interface CentraleInfos {
  resume: ResumeCentrale | null;   // null si la centrale est absente du fichier
  tranches: FicheTranche[];
  meta: MetaInfos | null;
}

// @Injectable({ providedIn: 'root' }) : Angular instancie ce service
// une seule fois pour toute l'application (singleton). Tous les
// composants qui l'injectent partagent donc la même instance et
// bénéficient du cache shareReplay.
@Injectable({
  providedIn: 'root'
})
export class DatasetService {

  // ─── URLs des fichiers de données ──────────────────────────────────────────

  // donnees.json  : enregistrements horaires sur ~2 mois.
  //   Utilisé par les graphiques (histogram) qui nécessitent une
  //   granularité fine (1 point par heure).
  private baseUrl  = 'assets/donnees.json';
  private dailyUrl = 'assets/donnees_daily.json';

  // Chargés une seule fois au démarrage, résultats mis en cache par shareReplay(1)
  private allData$:      Observable<any[]>;   // données horaires ~2 mois (carte récente)
  private dailyData$:    Observable<any[]>;   // données journalières ~8 mois (histogramme)
  private events$:       Observable<any[]>;   // événements bruts (events.json)
  private units$:        Observable<any[]>;   // réacteurs + GPS (units.json)
  private indexedEvents$: Observable<Map<string, {b:number, e:number, a:number}[]>>;
  private infos$:        Observable<Record<string, any>>;   // fiches centrales (centrales_infos.json)
  private prodHoraire$:  Observable<ProductionHoraireFichier | null>;     // production RTE horaire (Groupe 2)
  private prodJour$:     Observable<ProductionJournaliereFichier | null>; // production RTE journalière (Groupe 2)

  constructor(private http: HttpClient) {
    // catchError avant shareReplay : en cas d'échec, {} est mis en cache
    // (pas de nouvelle requête à chaque ouverture du panneau).
    this.infos$ = this.http.get<Record<string, any>>('assets/centrales_infos.json').pipe(
      catchError(() => of({})),
      shareReplay(1)
    );
    // Production RTE : fichier absent → null mis en cache, aucune erreur affichée.
    this.prodHoraire$ = this.http.get<ProductionHoraireFichier>('assets/production_horaire.json').pipe(
      map(f => (f && f.unites ? f : null)),
      catchError(() => of(null)),
      shareReplay(1)
    );
    this.prodJour$ = this.http.get<ProductionJournaliereFichier>('assets/production_journaliere.json').pipe(
      map(f => (f && f.unites ? f : null)),
      catchError(() => of(null)),
      shareReplay(1)
    );
    this.allData$   = this.http.get<any[]>(this.baseUrl).pipe(shareReplay(1));
    this.dailyData$ = this.http.get<any[]>(this.dailyUrl).pipe(shareReplay(1));
    this.events$    = this.http.get<any[]>('assets/events.json').pipe(shareReplay(1), catchError(() => of([])));
    this.units$     = this.http.get<any[]>('assets/units.json').pipe(shareReplay(1),  catchError(() => of([])));

    // Pré-indexation des événements par unité : Map<nomUnité, [{b, e, a}]>
    // Calculé une seule fois (shareReplay), évite de re-parcourir 15 000 lignes à chaque requête
    this.indexedEvents$ = this.events$.pipe(
      map(evs => {
        const idx = new Map<string, {b:number, e:number, a:number}[]>();
        for (const ev of evs) {
          if (!idx.has(ev.u)) idx.set(ev.u, []);
          idx.get(ev.u)!.push({ b: new Date(ev.b).getTime(), e: new Date(ev.e).getTime(), a: ev.a });
        }
        return idx;
      }),
      shareReplay(1)
    );
  }

  // ─── API publique : données journalières ────────────────────────────────────

  /**
   * Retourne les enregistrements journaliers (donnees_daily.json).
   * Chaque enregistrement correspond à un relevé à midi pour une tranche donnée.
   *
   * Utilisation typique :
   *   - Carte : disponibilité par centrale/tranche à une date précise.
   *   - Listes déroulantes : noms des centrales et tranches disponibles.
   *
   * @param refinements  Filtres d'égalité { champ: [valeurs autorisées] }.
   *                     Ex : { nom_centrale: ['BUGEY'], tranche: ['T1'] }
   * @param where        Clause WHERE SQL simplifiée (voir applyWhere).
   *                     Ex : 'date_et_heure_fuseau_horaire_europe_paris>="2025-01-01"'
   * @returns Observable<any[]> : flux émettant le tableau filtré.
   */
  getDailyRecords(refinements?: Record<string, string[]>, where?: string): Observable<any[]> {
    return this.dailyData$.pipe(
      map((records: any[]) => {
        let filtered = records;

        // Étape 1 – Filtrage par refinements (égalité stricte sur chaque champ).
        // Pour chaque clé du dictionnaire, on ne garde que les lignes dont la
        // valeur du champ correspond à l'une des valeurs autorisées.
        if (refinements) {
          for (const [key, values] of Object.entries(refinements)) {
            if (!values || values.length === 0) continue; // filtre vide → on ignore
            filtered = filtered.filter(record =>
              // values.some() : au moins une valeur correspond (logique OU)
              values.some((v: string) => String(record[key] ?? '') === String(v))
            );
          }
        }

        // Étape 2 – Filtrage par clause WHERE (comparaisons, LIKE, etc.)
        if (where && where.trim()) {
          filtered = this.applyWhere(filtered, where);
        }

        return filtered;
      })
    );
  }

  // ─── API publique : données brutes (compatibilité) ──────────────────────────

  /** Retourne le flux brut de donnees.json sans aucun filtrage. */
  getDataset(): Observable<any> {
    return this.allData$;
  }

  /**
   * Alias de getDataset(), conservé pour la compatibilité avec
   * d'anciens appels qui passaient des refinements.
   * Le paramètre refinements est ignoré ici ; préférer getDatasetAllRecords
   * pour un filtrage effectif.
   */
  getCentrale(refinements: any = {}): Observable<any> {
    return this.allData$;
  }

  // ─── API publique : données horaires filtrées ───────────────────────────────

  /**
   * Filtre les données horaires (donnees.json) avec tri optionnel.
   * C'est la méthode principale utilisée par le composant histogram
   * pour construire les séries temporelles des graphiques.
   *
   * Différences avec getDailyRecords :
   *   - Lit donnees.json (hourly) au lieu de donnees_daily.json (daily).
   *   - Gère un cas spécial pour le champ date_et_heure_… : comparaison
   *     par préfixe de date (startsWith) pour filtrer par jour entier.
   *   - Gère un cas spécial pour heure_… : comparaison numérique.
   *   - Supporte le tri par champ (orderBy).
   *
   * @param refinements  { champ: [valeurs] } — même logique que getDailyRecords,
   *                     avec les cas spéciaux date/heure ci-dessus.
   * @param _fields      Liste de champs à retourner (ignorée côté client ;
   *                     conservée pour maintenir la même signature qu'un vrai
   *                     appel API REST qui supporterait la projection de colonnes).
   * @param where        Clause WHERE SQL simplifiée (voir applyWhere).
   * @param orderBy      Champ de tri + direction : ex "date_et_heure_… ASC".
   * @returns Observable<any[]> : flux émettant le tableau filtré et trié.
   */
  getDatasetAllRecords(
    refinements?: Record<string, string[]>,
    _fields?: string[],
    where?: string,
    orderBy?: string
  ): Observable<any[]> {
    return this.allData$.pipe(
      map((records: any[]) => {
        let filtered = records;

        // --- Filtrage par refinements ---
        if (refinements) {
          for (const [key, values] of Object.entries(refinements)) {
            if (!values || values.length === 0) continue;
            filtered = filtered.filter(record => {
              const rv = record[key];
              return values.some((v: string) => {
                // Cas spécial 1 – Champ datetime : on compare uniquement
                // le préfixe YYYY-MM-DD pour filtrer toute une journée.
                // Ex : v = "2025-09-01" correspond à "2025-09-01T12:00:00+02:00".
                if (key === 'date_et_heure_fuseau_horaire_europe_paris') {
                  return String(rv).startsWith(v);
                }
                // Cas spécial 2 – Champ heure : comparaison numérique
                // (le JSON stocke des entiers 0–23).
                if (key === 'heure_fuseau_horaire_europe_paris') {
                  return Number(rv) === Number(v);
                }
                // Cas général : égalité de chaînes (ex. nom_centrale, tranche).
                return String(rv) === String(v);
              });
            });
          }
        }

        // --- Filtrage par clause WHERE (LIKE, >=, <=, >, <, =) ---
        if (where && where.trim()) {
          filtered = this.applyWhere(filtered, where);
        }

        // --- Tri ---
        // On extrait le nom du champ en supprimant le suffixe "ASC"/"DESC",
        // puis on trie avec sort() sur une copie du tableau (spread [...])
        // pour ne pas muter le cache shareReplay.
        if (orderBy) {
          const field = orderBy.trim().replace(/\s+(asc|desc)$/i, '').trim();
          const desc  = /desc$/i.test(orderBy.trim()); // true si "DESC"
          filtered = [...filtered].sort((a, b) => {
            const va = a[field];
            const vb = b[field];
            if (va < vb) return desc ? 1 : -1;   // ordre inverse si DESC
            if (va > vb) return desc ? -1 : 1;
            return 0; // égalité
          });
        }

        return filtered;
      })
    );
  }

  // ─── API publique : limites de dates ───────────────────────────────────────

  /**
   * Calcule la date minimale et maximale présentes dans donnees_daily.json.
   * Utilisé par les composants pour initialiser les sélecteurs de date
   * (ne pas proposer de dates hors de la plage disponible).
   *
   * Si donnees_daily.json est absent ou vide, bascule automatiquement sur
   * getDateLimits() (donnees.json) via catchError.
   */
  getDailyDateLimits(): Observable<any> {
    return this.dailyData$.pipe(
      map((records: any[]) => this.computeDateLimits(records)),
      // catchError : si le fichier daily est manquant, on utilise le fallback
      catchError(() => this.getDateLimits())
    );
  }

  /**
   * Calcule la date minimale et maximale présentes dans donnees.json (horaire).
   * Retourne un objet au format { total_count, results: [{ min(…), max(…) }] }
   * qui imite la réponse de l'API EDF Odre, pour faciliter la future migration.
   */
  getDateLimits(): Observable<any> {
    return this.allData$.pipe(map((records: any[]) => this.computeDateLimits(records)));
  }

  /**
   * Calcule min et max du champ datetime sur un tableau d'enregistrements.
   * La comparaison de chaînes ISO 8601 est lexicographiquement correcte
   * (les dates ISO se trient comme des chaînes).
   *
   * Si le tableau est vide, retourne une plage par défaut large
   * (2023-01-01 → 2026-12-31) pour éviter des erreurs dans l'interface.
   */
  private computeDateLimits(records: any[]): any {
    if (!records || records.length === 0) {
      // Valeurs par défaut : plage large, l'interface restera utilisable
      return {
        total_count: 1,
        results: [{
          'min(date_et_heure_fuseau_horaire_europe_paris)': '2023-01-01T00:00:00+00:00',
          'max(date_et_heure_fuseau_horaire_europe_paris)': '2026-12-31T23:00:00+00:00'
        }]
      };
    }

    // Extraction de toutes les dates non-nulles
    const dates: string[] = records
      .map((r: any) => r.date_et_heure_fuseau_horaire_europe_paris)
      .filter(Boolean); // élimine les valeurs null/undefined/''

    // reduce() pour trouver min et max en un seul parcours par appel
    const minDate = dates.reduce((a, b) => (a < b ? a : b));
    const maxDate = dates.reduce((a, b) => (a > b ? a : b));

    // Format imité de la réponse API EDF pour compatibilité future
    return {
      total_count: 1,
      results: [{
        'min(date_et_heure_fuseau_horaire_europe_paris)': minDate,
        'max(date_et_heure_fuseau_horaire_europe_paris)': maxDate
      }]
    };
  }

  // ─── Méthodes basées sur les événements bruts (events.json + units.json) ─────
  //
  // Ces méthodes calculent la disponibilité à la demande depuis les événements
  // d'indisponibilité bruts. Avantages vs fichiers pré-calculés :
  //   - Résolution horaire parfaite pour N'IMPORTE quelle date depuis 2014
  //   - Un seul fichier events.json (~1.2 MB) chargé une seule fois
  //   - Calcul instantané côté navigateur (<5 ms par requête)

  /**
   * Calcule la disponibilité de tous les réacteurs pour une date et heure précise.
   * Utilisé par la carte (marqueurs) et le panneau centrale (détail par tranche).
   *
   * Algorithme : pour chaque réacteur, cherche les événements dont la période
   * couvre le timestamp demandé. Si trouvé → min des puissances disponibles.
   * Si aucun événement → puissance nominale (réacteur à pleine capacité).
   */
  getSnapshotForDateTime(date: string, hour: number): Observable<any[]> {
    const pad = (n: number) => n.toString().padStart(2, '0');
    const ts  = new Date(`${date}T${pad(hour)}:00:00`).getTime();

    return combineLatest([this.indexedEvents$, this.units$]).pipe(
      map(([byUnit, units]) =>
        (units as any[])
          .filter(unit => {
            if (unit.from && ts < new Date(unit.from).getTime()) return false;
            if (unit.to   && ts > new Date(unit.to).getTime())   return false;
            return true;
          })
          .map(unit => {
            const evs      = byUnit.get(unit.unit) ?? [];
            const covering = evs.filter(e => e.b <= ts && e.e >= ts);
            const available = covering.length > 0
              ? Math.min(...covering.map(e => e.a))
              : unit.nominal;
            return {
              tranche:   unit.unit,
              centrale:  unit.centrale,
              puissance_disponible: available,
              date_et_heure_fuseau_horaire_europe_paris: `${date}T${pad(hour)}:00:00`,
              heure_fuseau_horaire_europe_paris: hour,
              point_gps_modifie_pour_afficher_la_carte_opendata: unit.gps
            };
          })
      )
    );
  }

  /**
   * Calcule une série temporelle (un point par jour à midi) pour une liste de tranches.
   * Utilisé par le graphique historique de l'histogramme.
   */
  // Résolution adaptive : horaire si ≤ 31 jours, journalière sinon
  private readonly HOURLY_THRESHOLD_DAYS = 31;

  private buildTimestamps(dateFrom: string, dateTo: string): number[] {
    const days = (new Date(dateTo).getTime() - new Date(dateFrom).getTime()) / 86400000;
    const hourly = days <= this.HOURLY_THRESHOLD_DAYS;
    const ts: number[] = [];
    const cur = hourly
      ? new Date(`${dateFrom}T00:00:00`)
      : new Date(`${dateFrom}T12:00:00`);
    const end = hourly
      ? new Date(`${dateTo}T23:00:00`)
      : new Date(`${dateTo}T12:00:00`);
    while (cur <= end) {
      ts.push(cur.getTime());
      hourly ? cur.setHours(cur.getHours() + 1) : cur.setDate(cur.getDate() + 1);
    }
    return ts;
  }

  getTimeSeriesForTranches(
    tranches: string[],
    dateFrom: string,
    dateTo: string
  ): Observable<{tranche: string; series: [number, number | null][]; nominal: number}[]> {
    return combineLatest([this.indexedEvents$, this.units$]).pipe(
      map(([byUnit, units]) => {
        const timestamps = this.buildTimestamps(dateFrom, dateTo);
        return tranches.map(name => {
          const unit    = (units as any[]).find(u => u.unit === name);
          const nominal = unit?.nominal ?? 0;
          const evs     = byUnit.get(name) ?? [];
          // Hors période d'exploitation (from/to de units.json) : null = pas de point
          const fromTs  = unit?.from ? new Date(unit.from).getTime() : -Infinity;
          const toTs    = unit?.to   ? new Date(unit.to).getTime()   : Infinity;
          const series: [number, number | null][] = timestamps.map(ts => {
            if (ts < fromTs || ts > toTs) return [ts, null];
            const covering = evs.filter(e => e.b <= ts && e.e >= ts);
            return [ts, covering.length > 0 ? Math.min(...covering.map(e => e.a)) : nominal];
          });
          return { tranche: name, series, nominal };
        });
      })
    );
  }

  /**
   * Calcule la production totale agrégée sur la période.
   * Si `centrale` est fourni, n'agrège que les réacteurs de ce site.
   * Sinon, agrège tout le parc français.
   * Retourne aussi la puissance nominale totale pour la ligne de référence.
   */
  getTotalProductionSeries(
    dateFrom: string,
    dateTo: string,
    centrale?: string
  ): Observable<{series: [number, number][]; nominalSeries: [number, number][]}> {
    return combineLatest([this.indexedEvents$, this.units$]).pipe(
      map(([byUnit, units]) => {
        const timestamps = this.buildTimestamps(dateFrom, dateTo);
        // Filtrage par centrale si fourni, puis précalcul des timestamps from/to
        const unitsWithTs = (units as any[])
          .filter(u => !centrale || u.centrale === centrale)
          .map(u => ({
            ...u,
            fromTs: u.from ? new Date(u.from).getTime() : null,
            toTs:   u.to   ? new Date(u.to).getTime()   : null
          }));

        const series: [number, number][] = timestamps.map(ts => {
          let total = 0;
          for (const unit of unitsWithTs) {
            if (unit.fromTs !== null && ts < unit.fromTs) continue;
            if (unit.toTs   !== null && ts > unit.toTs)   continue;
            const evs      = byUnit.get(unit.unit) ?? [];
            const covering = evs.filter(e => e.b <= ts && e.e >= ts);
            total += covering.length > 0 ? Math.min(...covering.map(e => e.a)) : unit.nominal;
          }
          return [ts, total] as [number, number];
        });

        const nominalSeries: [number, number][] = timestamps.map(ts => {
          let nom = 0;
          for (const unit of unitsWithTs) {
            if (unit.fromTs !== null && ts < unit.fromTs) continue;
            if (unit.toTs   !== null && ts > unit.toTs)   continue;
            nom += unit.nominal;
          }
          return [ts, nom] as [number, number];
        });

        return { series, nominalSeries };
      })
    );
  }

  // ─── Production réelle RTE (Groupe 2) ───────────────────────────────────────
  //
  // Les timestamps sont en millisecondes, comme ceux de getTimeSeriesForTranches :
  // les séries de production se superposent donc directement aux courbes de
  // disponibilité dans l'histogramme (tâche T2.3).

  /** Vrai dès qu'au moins un des deux fichiers de production est présent. */
  hasProduction(): Observable<boolean> {
    return combineLatest([this.prodHoraire$, this.prodJour$]).pipe(map(([h, j]) => !!(h || j)));
  }

  /** Métadonnées (source, période couverte), null sans fichier. */
  getProductionMeta(): Observable<ProductionMeta | null> {
    return combineLatest([this.prodHoraire$, this.prodJour$]).pipe(map(([h, j]) => h?._meta ?? j?._meta ?? null));
  }

  /**
   * Production de chaque réacteur à une date et une heure (heure locale du
   * navigateur, comme getSnapshotForDateTime). Valeur horaire si l'instant est
   * dans la fenêtre du fichier horaire, sinon moyenne du jour.
   * Réacteur absent du résultat = pas de donnée (afficher « Non disponible »).
   */
  getProductionSnapshot(date: string, hour: number): Observable<Record<string, ProductionPoint>> {
    const ts = new Date(`${date}T${hour.toString().padStart(2, '0')}:00:00`).getTime();
    return combineLatest([this.prodHoraire$, this.prodJour$]).pipe(
      map(([h, j]) => {
        const res: Record<string, ProductionPoint> = {};
        const noms = new Set([...Object.keys(h?.unites ?? {}), ...Object.keys(j?.unites ?? {})]);
        for (const nom of noms) {
          const p = this.productionA(h, j, nom, ts);
          if (p) res[nom] = p;
        }
        return res;
      })
    );
  }

  /**
   * Séries de production par réacteur, avec exactement les mêmes timestamps que
   * getTimeSeriesForTranches (horaire si ≤ 31 jours, sinon un point par jour à
   * midi). null = pas de donnée à ce point (trou dans la courbe Highcharts).
   */
  getProductionSeriesForTranches(
    tranches: string[], dateFrom: string, dateTo: string
  ): Observable<{ tranche: string; series: [number, number | null][] }[]> {
    return combineLatest([this.prodHoraire$, this.prodJour$]).pipe(
      map(([h, j]) => {
        const timestamps = this.buildTimestamps(dateFrom, dateTo);
        return tranches.map(nom => ({
          tranche: nom,
          series: timestamps.map(ts => [ts, this.productionA(h, j, nom, ts)?.mw ?? null] as [number, number | null])
        }));
      })
    );
  }

  /**
   * Production totale (parc ou centrale) sur la période. Un point vaut null si
   * aucun réacteur n'a de donnée ; sinon c'est la somme des réacteurs connus.
   * Somme NETTE : la consommation des réacteurs à l'arrêt (valeurs négatives)
   * est déduite, comme dans eCO2mix.
   */
  getTotalRealProductionSeries(
    dateFrom: string, dateTo: string, centrale?: string
  ): Observable<[number, number | null][]> {
    return combineLatest([this.prodHoraire$, this.prodJour$, this.units$]).pipe(
      map(([h, j, units]) => {
        const noms = (units as any[]).filter(u => !centrale || u.centrale === centrale).map(u => u.unit);
        return this.buildTimestamps(dateFrom, dateTo).map(ts => {
          let total: number | null = null;
          for (const nom of noms) {
            const p = this.productionA(h, j, nom, ts, true);
            if (p) total = (total ?? 0) + p.mw;
          }
          return [ts, total] as [number, number | null];
        });
      })
    );
  }

  /**
   * Valeur horaire si disponible, sinon moyenne du jour de Paris, sinon null.
   * Une valeur négative (réacteur à l'arrêt qui consomme pour ses auxiliaires)
   * est affichée 0 pour un réacteur seul ; net = true la garde (sommes de site
   * ou du parc, comme eCO2mix). Les totaux annuels de la fiche sont aussi nets.
   */
  private productionA(
    h: ProductionHoraireFichier | null, j: ProductionJournaliereFichier | null, nom: string, ts: number,
    net = false
  ): ProductionPoint | null {
    const serieH = h?.unites[nom];
    if (h && serieH) {
      const i = Math.floor((ts - Date.parse(h.debut_utc)) / (h.pas_s * 1000));
      const v = i >= 0 && i < serieH.length ? serieH[i] : null;
      if (v !== null && v !== undefined) return { mw: net ? v : Math.max(0, v), resolution: 'heure' };
    }
    const serieJ = j?.unites[nom];
    if (j && serieJ) {
      const jour = this.jourParis(ts);
      const i = Math.round((Date.parse(`${jour}T00:00:00Z`) - Date.parse(`${j.debut}T00:00:00Z`)) / 86400000);
      const v = i >= 0 && i < serieJ.length ? serieJ[i] : null;
      if (v !== null && v !== undefined) return { mw: net ? v : Math.max(0, v), resolution: 'jour' };
    }
    return null;
  }

  /** Jour AAAA-MM-JJ à Paris pour un timestamp (le fichier journalier est en jours de Paris). */
  private jourParis(ts: number): string {
    // Locale sv-SE : format AAAA-MM-JJ
    return new Date(ts).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  }

  // ─── Fiche centrale (Groupe 1) ──────────────────────────────────────────────

  /**
   * Fiche d'une centrale : résumé (_centrales[nom]) + fiche de chaque tranche.
   * nomCentrale est le nom de units.json (ex. "ST LAURENT"), identique aux
   * clés de _centrales et au champ "centrale" des tranches.
   * Si le fichier est absent ou la centrale inconnue : resume = null, tranches = [].
   */
  getCentraleInfos(nomCentrale: string): Observable<CentraleInfos> {
    return this.infos$.pipe(
      map(infos => {
        const brut = infos?.['_centrales']?.[nomCentrale];
        const resume: ResumeCentrale | null = brut
          ? { ...brut, sources: {
                nb_tranches: brut.sources?.nb_tranches ?? null,
                caracteristiques: this.parseSource(brut.sources?.caracteristiques) } }
          : null;

        const tranches: FicheTranche[] = Object.entries(infos ?? {})
          .filter(([nom, f]: [string, any]) => !nom.startsWith('_') && f?.centrale === nomCentrale)
          .map(([nom, f]: [string, any]) => ({
            ...f,
            nom,
            sources: {
              caracteristiques: this.parseSource(f.sources?.caracteristiques),
              arret_definitif:  this.parseSource(f.sources?.arret_definitif),
              indicateurs:      this.parseSource(f.sources?.indicateurs),
              production:       this.parseSource(f.sources?.production)
            }
          }))
          .sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true }));

        const m = infos?.['_meta'];
        const meta: MetaInfos | null = m
          ? { derniere_publication: m.derniere_publication ?? null, genere_le: m.genere_le ?? null }
          : null;

        return { resume, tranches, meta };
      })
    );
  }

  /**
   * Chiffres clés du parc pour la page pédagogique, calculés à l'ouverture :
   *  - parc : réacteurs et centrales en service, puissance installée (centrales_infos.json) ;
   *  - maintenant : puissance disponible à l'heure courante d'après les
   *    indisponibilités déclarées (events.json, mêmes règles que la carte) ;
   *  - production : dernière heure mesurée par RTE (production_horaire.json), somme nette,
   *    null si le fichier est absent.
   * Les réacteurs arrêtés définitivement (Fessenheim) sont exclus partout.
   */
  getChiffresParc(): Observable<ChiffresParc> {
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    return combineLatest([this.infos$, this.getSnapshotForDateTime(date, now.getHours()), this.prodHoraire$]).pipe(
      map(([infos, snapshot, h]) => {
        const enService = Object.entries(infos ?? {})
          .filter(([nom, f]: [string, any]) => !nom.startsWith('_') && f?.statut === 'en service');
        const noms = new Set(enService.map(([nom]) => nom));
        const actuels = snapshot.filter(r => noms.has(r.tranche));

        let production: ChiffresParc['production'] = null;
        if (h) {
          // Dernière heure où tous les réacteurs en service ont une valeur
          const n = Math.max(...Object.values(h.unites).map(s => s.length));
          for (let i = n - 1; i >= 0 && !production; i--) {
            const vals = [...noms].map(nom => h.unites[nom]?.[i]);
            if (vals.every(v => v !== null && v !== undefined)) {
              production = {
                mw: vals.reduce((t: number, v) => t + (v as number), 0),
                instant: new Date(Date.parse(h.debut_utc) + i * h.pas_s * 1000).toISOString()
              };
            }
          }
        }

        return {
          reacteurs: enService.length,
          centrales: new Set(enService.map(([, f]: [string, any]) => f.centrale)).size,
          puissanceInstalleeMw: enService.reduce((t, [, f]: [string, any]) => t + (f.puissance_installee_mw ?? 0), 0),
          maintenant: {
            instant: now.toISOString(),
            disponibleMw: actuels.reduce((t, r) => t + (r.puissance_disponible || 0), 0),
            reacteursDisponibles: actuels.filter(r => r.puissance_disponible > 0).length
          },
          production,
          dernierePublication: infos?.['_meta']?.derniere_publication ?? null
        };
      })
    );
  }

  /**
   * Découpe un texte de source du type
   * "Titre (https://…), récupéré le AAAA-MM-JJ" en { texte, url, date }.
   */
  private parseSource(texte: string | null | undefined): SourceInfo | null {
    if (!texte) return null;
    const url  = texte.match(/https?:\/\/[^\s)]+/)?.[0] ?? null;
    const date = texte.match(/(\d{4}-\d{2}-\d{2})\s*$/)?.[1] ?? null;
    return { texte, url, date };
  }

  /** Liste de tous les réacteurs connus (pour les listes déroulantes). */
  getUnits(): Observable<any[]> {
    return this.units$;
  }

  /** Plage de dates couverte par les événements (pour les sélecteurs de date). */
  getEventDateRange(): Observable<{min: string; max: string}> {
    return this.events$.pipe(
      map(evs => {
        const maxDate = new Date();
        maxDate.setMonth(maxDate.getMonth() + 1);
        const max = maxDate.toISOString().split('T')[0];
        if (!evs.length) return { min: '2014-01-01', max };
        const min = evs.map(e => e.b).reduce((a, b) => a < b ? a : b).substring(0, 10);
        return { min, max };
      })
    );
  }

  // ─── Méthodes secondaires (stubs de compatibilité) ─────────────────────────
  //
  // Ces méthodes correspondent à des endpoints de l'API EDF Odre
  // (formats d'export, facettes, pièces jointes...) qui ne sont pas
  // encore implémentées. Elles retournent le flux brut allData$ pour
  // que le code appelant ne plante pas, même si le résultat n'est pas
  // structuré comme prévu par l'API réelle.

  getDatasetExportFormats(dataset_id?: string): Observable<any> {
    return this.allData$;
  }

  getExportDataset(dataset_id?: string, format?: string): Observable<any> {
    return this.allData$;
  }

  getExportDatasetCSV(dataset_id?: string): Observable<any> {
    return this.allData$;
  }

  getExportDatasetGPX(dataset_id?: string, format?: string): Observable<any> {
    return this.allData$;
  }

  getDatasetFacets(dataset_id?: string): Observable<any> {
    return this.allData$;
  }

  getDatasetAttachements(dataset_id?: string): Observable<any> {
    return this.allData$;
  }

  // ─── Helpers de filtrage privés ─────────────────────────────────────────────

  /**
   * Découpe une clause WHERE en conditions unitaires séparées par AND,
   * puis applique chacune sur chaque enregistrement.
   * Toutes les conditions doivent être vraies (logique ET) pour qu'un
   * enregistrement soit conservé.
   *
   * Exemple : 'nom_centrale like "%BUGEY%" AND tranche="T1"'
   *   → deux conditions, les deux doivent être satisfaites.
   */
  private applyWhere(records: any[], where: string): any[] {
    // Découpage sur le mot-clé AND (insensible à la casse)
    const conditions = where.split(/\s+AND\s+/i).map(c => c.trim());
    // filter() + every() : on ne garde que les lignes qui passent TOUTES les conditions
    return records.filter(record =>
      conditions.every(cond => this.evalCondition(record, cond))
    );
  }

  /**
   * Évalue une condition unitaire sur un enregistrement.
   * Supporte les opérateurs SQL courants dans l'ordre suivant :
   *   1. LIKE   : field like '%pattern%'  → regex avec % = .* et _ = .
   *   2. >=     : field>="valeur"         → comparaison date ou chaîne
   *   3. <=     : field<="valeur"
   *   4. >      : field>"valeur"
   *   5. <      : field<"valeur"
   *   6. =      : field = 'valeur'        → égalité stricte de chaîne
   *   (default) : true  → condition non reconnue, on ne filtre pas
   *
   * Pour les comparaisons >=, <=, >, < : on essaie d'abord de parser
   * les deux opérandes en Date (pour les champs datetime). Si l'une
   * des deux n'est pas une date valide, on compare les chaînes brutes.
   */
  private evalCondition(record: any, condition: string): boolean {

    // ── 1. LIKE ──────────────────────────────────────────────────────────────
    // Syntaxe : field like '%pattern%'
    // Conversion du pattern SQL en expression régulière :
    //   % → .*  (n'importe quelle séquence de caractères)
    //   _ → .   (n'importe quel caractère unique)
    const likeMatch = condition.match(/^(\w+)\s+like\s+'(.+)'$/i);
    if (likeMatch) {
      const [, field, pattern] = likeMatch;
      const value    = String(record[field] ?? '');
      const regexStr = '^' + pattern.replace(/%/g, '.*').replace(/_/g, '.') + '$';
      return new RegExp(regexStr, 'i').test(value); // insensible à la casse
    }

    // ── 2. >= (supérieur ou égal) ─────────────────────────────────────────────
    // Syntaxe : field>="2025-01-01T00:00:00"
    // On compare d'abord en tant que Date, sinon en tant que chaîne.
    const gteMatch = condition.match(/^(\w+)>="(.+)"$/);
    if (gteMatch) {
      const [, field, threshold] = gteMatch;
      const recDate = new Date(record[field]);
      const thrDate = new Date(threshold);
      return !isNaN(recDate.getTime()) && !isNaN(thrDate.getTime())
        ? recDate >= thrDate
        : String(record[field] ?? '') >= threshold;
    }

    // ── 3. <= (inférieur ou égal) ─────────────────────────────────────────────
    const lteMatch = condition.match(/^(\w+)<="(.+)"$/);
    if (lteMatch) {
      const [, field, threshold] = lteMatch;
      const recDate = new Date(record[field]);
      const thrDate = new Date(threshold);
      return !isNaN(recDate.getTime()) && !isNaN(thrDate.getTime())
        ? recDate <= thrDate
        : String(record[field] ?? '') <= threshold;
    }

    // ── 4. > (strictement supérieur) ─────────────────────────────────────────
    const gtMatch = condition.match(/^(\w+)>"(.+)"$/);
    if (gtMatch) {
      const [, field, threshold] = gtMatch;
      const recDate = new Date(record[field]);
      const thrDate = new Date(threshold);
      return !isNaN(recDate.getTime()) && !isNaN(thrDate.getTime())
        ? recDate > thrDate
        : String(record[field] ?? '') > threshold;
    }

    // ── 5. < (strictement inférieur) ─────────────────────────────────────────
    const ltMatch = condition.match(/^(\w+)<"(.+)"$/);
    if (ltMatch) {
      const [, field, threshold] = ltMatch;
      const recDate = new Date(record[field]);
      const thrDate = new Date(threshold);
      return !isNaN(recDate.getTime()) && !isNaN(thrDate.getTime())
        ? recDate < thrDate
        : String(record[field] ?? '') < threshold;
    }

    // ── 6. = (égalité) ───────────────────────────────────────────────────────
    // Syntaxe : field = 'valeur'
    const eqMatch = condition.match(/^(\w+)\s*=\s*'(.+)'$/);
    if (eqMatch) {
      const [, field, value] = eqMatch;
      return String(record[field] ?? '') === value;
    }

    // ── Défaut : condition non reconnue → on ne filtre pas ───────────────────
    return true;
  }
}

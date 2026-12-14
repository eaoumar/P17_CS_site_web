// ============================================================
// centrale.component.ts
// Panneau de détail d'une centrale nucléaire.
//
// Rôle :
//   Ce composant est affiché à droite de la carte (ou en bottom sheet
//   sur mobile) quand l'utilisateur clique sur un marqueur.
//   Il affiche la liste des tranches de la centrale avec leur puissance
//   disponible à l'instant sélectionné, et permet de naviguer vers le
//   graphique historique d'une tranche spécifique.
//
// Communication avec le parent (MapComponent) :
//   - @Input() selectedDate / selectedHour : instant actuellement affiché.
//   - @Input() centralesData               : liste complète des centrales
//                                            (transmise au graphique via state).
//   - @Output() closePanel                 : notifie le parent de fermer le panneau.
//
// Synchronisation par query params :
//   ngOnInit s'abonne aux queryParams de l'URL (centrale, date, hour).
//   Quand MapComponent met à jour l'URL (sélection centrale, changement de
//   date/heure), ce composant se met à jour automatiquement sans échange
//   de données direct entre composants (découplage fort).
// ============================================================

import { Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { Subscription, combineLatest } from 'rxjs';
import { Dispo } from '../app.component.models';
import { CommonModule } from '@angular/common';
import { CentraleInfos, DatasetService, FicheTranche, ProductionPoint, SourceInfo } from '../srvices/dataset.service';
import { CO2_CHARBON_G_KWH, CO2_NUCLEAIRE_G_KWH, SOURCE_CO2_EDF } from '../co2';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import localeEn from '@angular/common/locales/en';

// Enregistrement des locales FR et EN pour les pipes Angular
// (DatePipe, DecimalPipe, CurrencyPipe...). Sans cet enregistrement,
// toLocaleDateString() et les pipes Angular utilisent uniquement
// la locale 'en-US' par défaut.
registerLocaleData(localeFr, 'fr');
registerLocaleData(localeEn, 'en');

@Component({
  selector: 'app-centrale',
  standalone: true,
  imports: [CommonModule, TranslateModule],
  templateUrl: './centrale.component.html',
  styleUrl: './centrale.component.scss'
})
export class CentraleComponent implements OnInit, OnDestroy {

  // ─── Entrées depuis le parent ─────────────────────────────────────────────

  // Heure sélectionnée (0–23) pour filtrer les données de disponibilité.
  @Input() selectedHour!: number;

  // Date sélectionnée au format YYYY-MM-DD.
  @Input() selectedDate!: string;

  // Liste complète des centrales, passée au graphique lors de la navigation
  // vers /histogram (via router.navigate state).
  @Input() centralesData: Dispo[] = [];

  // ─── Sortie vers le parent ────────────────────────────────────────────────

  // Émis quand l'utilisateur clique sur "Fermer". MapComponent referme
  // le panneau et recentre la carte sur la France entière.
  @Output() closePanel = new EventEmitter<void>();

  // ─── État interne ─────────────────────────────────────────────────────────

  // Nom de la centrale en cours d'affichage (lu depuis les query params).
  centraleName: string = '';

  // Données des tranches de la centrale pour l'instant sélectionné.
  // null = données pas encore chargées.
  additionalData: Dispo[] | null = null;

  // Contrôle l'animation d'entrée/sortie du panneau.
  // false = panneau masqué (avant ouverture ou après fermeture).
  isVisible: boolean = false;

  // ─── Fiche centrale (Groupe 1, assets/centrales_infos.json) ──────────────

  // Fiche de la centrale affichée. null = pas encore chargée (rien n'est affiché,
  // donc jamais de « 0 MW » pendant le chargement).
  infos: CentraleInfos | null = null;

  // Centrale à laquelle correspond `infos` (évite de recharger la fiche
  // quand seules la date ou l'heure changent).
  private infosCentrale = '';

  // Section « Fiche de la centrale » dépliée ou repliée.
  ficheOuverte = true;

  // Année choisie dans la section « Arrêts » (null tant qu'aucune donnée).
  anneeArrets: string | null = null;

  /** Production réelle RTE (Groupe 2) à l'instant choisi, par tranche. null = fichiers absents. */
  production: Record<string, ProductionPoint> | null = null;

  /** Année affichée dans le bloc « Production annuelle » de la fiche. */
  anneeProduction: string | null = null;

  private productionSub?: Subscription;

  // Abonnements RxJS, annulés proprement dans ngOnDestroy.
  private subs = new Subscription();

  constructor(
    private datasetService: DatasetService,
    private router: Router,
    public translate: TranslateService,   // public : utilisé dans le template via translate.currentLang
    private route: ActivatedRoute
  ) {}

  // ─── Cycle de vie Angular ─────────────────────────────────────────────────

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    this.productionSub?.unsubscribe();
  }

  /**
   * Abonnement aux query params de l'URL.
   * Quand MapComponent met à jour ?centrale=X&date=Y&hour=Z, ce composant
   * reçoit immédiatement les nouvelles valeurs et recharge les données.
   *
   * Avantage de cette approche vs @Input : le composant reste synchronisé
   * même si l'URL change d'un autre endroit (ex: bouton précédent du navigateur).
   */
  ngOnInit() {
    this.subs.add(this.route.queryParams.subscribe(params => {
      this.centraleName = params['centrale'] || '';
      this.selectedDate = params['date']     || '';
      this.selectedHour = parseInt(params['hour'] || '12', 10);

      if (this.centraleName) {
        this.isVisible = true;      // déclenche l'animation d'entrée
        this.fetchAdditionalData(); // charge les données des tranches
      }
    }));
  }

  // ─── Construction des filtres ─────────────────────────────────────────────

  /**
   * Construit le dictionnaire de refinements pour filtrer les données
   * sur l'instant sélectionné (date + heure).
   * Utilisé dans fetchAdditionalData().
   */
  private getRefinements(): Record<string, string[]> {
    const hour = this.selectedHour.toString().padStart(2, '0');
    return {
      date_et_heure_fuseau_horaire_europe_paris: [this.selectedDate || new Date().toISOString().split('T')[0]],
      heure_fuseau_horaire_europe_paris: [hour]
    };
  }

  // ─── Navigation ───────────────────────────────────────────────────────────

  /**
   * Navigue vers la page histogramme en présélectionnant la tranche cliquée.
   *
   * Deux mécanismes de passage de données :
   *   1. Query params : centrale, tranche, date → persistés dans l'URL
   *      (permettent de partager le lien et de restaurer l'état).
   *   2. Router state : selectedCentraleData + centralesData → transmis
   *      en mémoire (non persisté dans l'URL, évite une URL trop longue).
   */
  goToHistogram(tranche: string): void {
    if (this.additionalData) {
      this.router.navigate(['/histogram'], {
        queryParams: {
          centrale: this.centraleName,
          tranche:  tranche,
          date:     this.selectedDate
        },
        state: {
          selectedCentraleData: {
            centrale: this.centraleName,
            tranches: this.additionalData
          },
          centralesData: this.centralesData
        }
      });
    }
  }

  // ─── Chargement des données ───────────────────────────────────────────────

  /**
   * Charge la liste des tranches de la centrale sélectionnée pour
   * l'instant sélectionné (date + heure).
   *
   * Filtres appliqués :
   *   - Refinements : date et heure exactes.
   *   - Clause WHERE : centrale = 'NOM' (égalité stricte).
   *   - Tri par nom de tranche (ASC) : T1 avant T2 avant T3...
   *
   * Le cast "(this.datasetService as any)" contourne la vérification
   * TypeScript sur le nombre d'arguments, car la signature publique
   * du service a été simplifiée pour le JSON local vs l'API d'origine
   * qui avait plus de paramètres.
   */
  fetchAdditionalData(): void {
    if (!this.centraleName) return;

    this.fetchInfos();
    this.fetchProduction();

    this.datasetService.getSnapshotForDateTime(this.selectedDate, this.selectedHour)
    .subscribe({
      next: (data: any[]) => {
        this.additionalData = data
          .filter(r => r.centrale === this.centraleName)
          .sort((a, b) => a.tranche.localeCompare(b.tranche));
        this.isVisible = true;
      },
      error: (error: any) => {
        console.error('Erreur lors de la récupération des données :', error);
        this.additionalData = null;
      }
    });
  }

  // ─── Fiche centrale ──────────────────────────────────────────────────────

  /** Charge la fiche (centrales_infos.json) si la centrale a changé. */
  private fetchInfos(): void {
    if (this.infosCentrale === this.centraleName) return;
    const nom = this.centraleName;
    this.infosCentrale = nom;
    this.infos = null;
    this.anneeArrets = null;

    this.subs.add(this.datasetService.getCentraleInfos(nom).subscribe(infos => {
      if (nom !== this.centraleName) return; // réponse d'une centrale précédente
      this.infos = infos;
      // Par défaut : dernière année complète (antérieure à l'année de génération du fichier),
      // sinon la dernière année disponible.
      const annees = this.anneesArrets();
      const enCours = this.anneeEnCours();
      const completes = enCours ? annees.filter(a => a < enCours) : annees;
      this.anneeArrets = completes.length ? completes[completes.length - 1]
                       : annees.length ? annees[annees.length - 1] : null;
      // Production : dernière année complète (couverture ≥ 95 %), sinon la dernière.
      const anneesP = this.anneesProduction();
      const completesP = anneesP.filter(a => (this.couvertureMin(a) ?? 0) >= 0.95);
      this.anneeProduction = completesP.length ? completesP[completesP.length - 1]
                           : anneesP.length ? anneesP[anneesP.length - 1] : null;
    }));
  }

  /**
   * Production réelle à l'instant choisi (production_horaire.json, ou moyenne
   * du jour). Si aucun fichier de production n'existe, production reste null
   * et le panneau n'affiche rien de plus qu'avant.
   */
  private fetchProduction(): void {
    this.productionSub?.unsubscribe();
    const cle = `${this.selectedDate}|${this.selectedHour}`;
    this.productionSub = combineLatest([
      this.datasetService.hasProduction(),
      this.datasetService.getProductionSnapshot(this.selectedDate, this.selectedHour)
    ]).subscribe(([ok, p]) => {
      if (cle !== `${this.selectedDate}|${this.selectedHour}`) return; // réponse d'un autre instant
      this.production = ok ? p : null;
    });
  }

  /** Production totale de la centrale (somme des tranches connues), null si aucune. */
  totalProduction(): number | null {
    if (!this.production || !this.additionalData) return null;
    const connues = this.additionalData.map(t => this.production![t.tranche]).filter(Boolean);
    return connues.length ? connues.reduce((s, p) => s + p!.mw, 0) : null;
  }

  /** Vrai si au moins une tranche n'a qu'une moyenne journalière à cet instant. */
  productionJournaliere(): boolean {
    return Object.values(this.production ?? {}).some(p => p.resolution === 'jour');
  }

  /** Années pour lesquelles au moins une tranche a une production annuelle. */
  anneesProduction(): string[] {
    const annees = new Set<string>();
    for (const t of this.infos?.tranches ?? []) Object.keys(t.production_annuelle_mwh ?? {}).forEach(a => annees.add(a));
    return [...annees].sort();
  }

  /** Plus petite couverture de l'année parmi les tranches qui ont une valeur. */
  couvertureMin(annee: string): number | null {
    const c = (this.infos?.tranches ?? [])
      .map(t => t.production_couverture?.[annee])
      .filter((v): v is number => v !== null && v !== undefined);
    return c.length ? Math.min(...c) : null;
  }

  /** Production annuelle d'une tranche, en GWh (null si inconnue). */
  productionGWh(t: FicheTranche, annee: string | null): number | null {
    const v = annee ? t.production_annuelle_mwh?.[annee] : null;
    return v === null || v === undefined ? null : v / 1000;
  }

  /** Part des heures connues (en %) si l'année est incomplète pour la tranche, sinon null. */
  couverturePartielle(t: FicheTranche, annee: string | null): number | null {
    const c = annee ? t.production_couverture?.[annee] : null;
    return c === null || c === undefined || c >= 0.995 ? null : Math.round(c * 100);
  }

  /**
   * Émissions de CO₂ sur le cycle de vie d'une tranche pour l'année, en tonnes
   * (production annuelle RTE × facteur EDF). Une production nette négative
   * (réacteur à l'arrêt qui consomme) compte pour 0.
   */
  co2Tonnes(t: FicheTranche, annee: string | null, facteurG = CO2_NUCLEAIRE_G_KWH): number | null {
    const v = annee ? t.production_annuelle_mwh?.[annee] : null;
    if (v === null || v === undefined) return null;
    return Math.max(0, v) * facteurG / 1000;   // MWh × g/kWh = kg ; / 1000 = t
  }

  /** Total de la centrale pour l'année (null si aucune tranche n'a de valeur). */
  co2Centrale(annee: string | null, facteurG = CO2_NUCLEAIRE_G_KWH): number | null {
    const v = (this.infos?.tranches ?? [])
      .map(t => this.co2Tonnes(t, annee, facteurG))
      .filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  }

  readonly co2FacteurG = CO2_NUCLEAIRE_G_KWH;
  readonly co2CharbonG = CO2_CHARBON_G_KWH;
  readonly sourceCo2: SourceInfo = SOURCE_CO2_EDF;

  sourceProduction(): SourceInfo | null {
    return this.infos?.tranches.find(t => t.sources.production)?.sources.production ?? null;
  }

  onAnneeProduction(event: Event): void {
    this.anneeProduction = (event.target as HTMLSelectElement).value;
  }

  toggleFiche(): void {
    this.ficheOuverte = !this.ficheOuverte;
  }

  /** Vrai si la valeur est connue (ni null, ni undefined, ni chaîne vide). */
  estConnue(v: unknown): boolean {
    return v !== null && v !== undefined && v !== '';
  }

  /** Commune, département, région de la centrale (identiques pour toutes ses tranches). */
  localisation(): { commune: string | null; departement: string | null; region: string | null } {
    const t = this.infos?.tranches.find(f => this.estConnue(f.commune)) ?? null;
    return {
      commune:     t?.commune ?? null,
      departement: t?.departement ?? null,
      region:      t?.region ?? null
    };
  }

  /** Source du bloc « Détail par tranche » (même jeu EDF pour toutes les tranches). */
  sourceTranches(): SourceInfo | null {
    return this.infos?.tranches.find(t => t.sources.caracteristiques)?.sources.caracteristiques ?? null;
  }

  /** Source du bloc « Arrêts ». null tant que les indicateurs ne sont pas calculés. */
  sourceArrets(): SourceInfo | null {
    return this.infos?.tranches.find(t => t.sources.indicateurs)?.sources.indicateurs ?? null;
  }

  /** Années disponibles pour les indicateurs d'arrêts, triées. Vide tant que arrets_par_an est null. */
  anneesArrets(): string[] {
    const annees = new Set<string>();
    for (const t of this.infos?.tranches ?? []) {
      Object.keys(t.arrets_par_an ?? {}).forEach(a => annees.add(a));
      Object.keys(t.jours_arret ?? {}).forEach(a => annees.add(a));
    }
    return [...annees].sort();
  }

  /** Année en cours au moment de la génération du fichier (ex. "2026"), null si inconnue. */
  anneeEnCours(): string | null {
    return this.infos?.meta?.genere_le?.substring(0, 4) ?? null;
  }

  /** Vrai si l'année choisie est l'année en cours (données partielles). */
  anneePartielle(): boolean {
    const enCours = this.anneeEnCours();
    return !!enCours && this.anneeArrets === enCours;
  }

  /** Format court de date selon la langue (FR : JJ/MM/AAAA). */
  formatDateCourt(): string {
    return this.translate.currentLang === 'en' ? 'MMM d, y' : 'dd/MM/yyyy';
  }

  onAnneeArrets(event: Event): void {
    this.anneeArrets = (event.target as HTMLSelectElement).value;
  }

  /** Nombre d'arrêts d'une tranche pour l'année choisie (null si inconnu). */
  valeurAnnee(serie: FicheTranche['arrets_par_an'], annee: string | null): number | null {
    if (!serie || !annee) return null;
    return serie[annee] ?? null;
  }

  /** Jours d'arrêt d'un type pour l'année choisie (null si inconnu). */
  joursAnnee(t: FicheTranche, annee: string | null, type: 'planned' | 'fortuitous' | 'total'): number | null {
    if (!t.jours_arret || !annee) return null;
    return t.jours_arret[annee]?.[type] ?? null;
  }

  /** Clé de suivi *ngFor des tranches de la fiche. */
  trackTranche(_: number, t: FicheTranche): string {
    return t.nom;
  }

  // ─── Fermeture du panneau ────────────────────────────────────────────────

  /**
   * Masque le panneau avec une animation (300 ms), puis émet closePanel
   * pour que MapComponent recentre la carte et mette à jour son état.
   *
   * Le délai de 300 ms correspond à la durée de la transition CSS
   * de fermeture définie dans centrale.component.scss.
   */
  close(): void {
    this.isVisible = false;
    setTimeout(() => {
      this.closePanel.emit();
    }, 300);
  }

  // ─── Calculs de puissance ────────────────────────────────────────────────

  /**
   * Calcule la puissance totale disponible de la centrale
   * (somme de toutes ses tranches à l'instant sélectionné).
   * Retourne 0 si les données ne sont pas encore chargées.
   */
  calculateTotalPower(): number {
    if (!this.additionalData) return 0;
    return this.additionalData.reduce((total, item) => total + item.puissance_disponible, 0);
  }

  /**
   * Calcule le pourcentage de puissance d'une tranche par rapport
   * à la tranche la plus puissante de la centrale.
   *
   * Utilisé pour afficher les barres de progression dans le panneau.
   * Exemple : si T1 = 900 MW et T2 = 1200 MW,
   *   T1 → (900/1200)*100 = 75%,  T2 → 100%.
   *
   * Note : on compare à la valeur max (pas à la puissance nominale)
   * pour que la barre la plus haute soit toujours à 100%,
   * rendant la comparaison visuelle entre tranches plus lisible.
   */
  calculatePowerPercentage(power: number): number {
    if (!this.additionalData || !this.additionalData.length) return 0;
    const maxPower = Math.max(...this.additionalData.map(item => item.puissance_disponible));
    return maxPower === 0 ? 0 : (power / maxPower) * 100;
  }

  // ─── Formatage ────────────────────────────────────────────────────────────

  /** Formate une date ISO en "12 janv. 2025" (locale française). */
  formatDate(date: string): string {
    return new Date(date).toLocaleDateString('fr-FR', {
      day:   '2-digit',
      month: 'short',
      year:  'numeric'
    });
  }

  /** Formate une heure entière en "08:00", "14:00", etc. */
  formatHour(hour: number): string {
    return hour.toString().padStart(2, '0') + ':00';
  }
}

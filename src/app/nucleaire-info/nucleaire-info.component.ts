// ============================================================
// nucleaire-info.component.ts
// Composant de la page pédagogique "Le nucléaire".
//
// Rôle :
//   Page statique d'information sur le fonctionnement d'un réacteur
//   nucléaire à eau pressurisée (REP), les circuits de refroidissement,
//   le réseau de transport d'électricité et les chiffres clés du parc
//   nucléaire français.
//
//   Le contenu textuel est entièrement géré par les fichiers de
//   traduction (src/assets/i18n/fr.json et en.json) via le pipe
//   | translate. Les chiffres clés (section 5) sont calculés depuis les
//   données du site via DatasetService.getChiffresParc().
// ============================================================

import { Component } from '@angular/core';
import { CommonModule, registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import localeEn from '@angular/common/locales/en';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { CO2_NUCLEAIRE_G_KWH, MOYENS_CO2, SOURCE_CO2_EDF, SOURCE_CO2_GIEC } from '../co2';
import { ChiffresParc, DatasetService } from '../srvices/dataset.service';

registerLocaleData(localeFr, 'fr');  // séparateur de milliers des nombres (pipe number)
registerLocaleData(localeEn, 'en');

@Component({
  selector: 'app-nucleaire-info',
  standalone: true,
  imports: [CommonModule, TranslateModule],
  templateUrl: './nucleaire-info.component.html',
  styleUrl: './nucleaire-info.component.scss'
})
export class NucleaireInfoComponent {

  /**
   * Liste des 6 étapes du cycle de fonctionnement d'un réacteur REP,
   * utilisée dans le template pour générer les cartes d'étapes via *ngFor.
   *
   * Chaque objet contient :
   *   - number   : numéro d'étape affiché dans le badge circulaire.
   *   - titleKey : clé i18n pour le titre (ex : "Fission nucléaire").
   *   - descKey  : clé i18n pour la description courte de l'étape.
   *
   * Les textes réels sont dans fr.json / en.json sous
   * NUCLEAIRE_INFO.FONCTIONNEMENT.STEP{n}_TITLE et STEP{n}_DESC.
   */
  readonly steps = [
    { number: 1, titleKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP1_TITLE', descKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP1_DESC' },
    { number: 2, titleKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP2_TITLE', descKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP2_DESC' },
    { number: 3, titleKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP3_TITLE', descKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP3_DESC' },
    { number: 4, titleKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP4_TITLE', descKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP4_DESC' },
    { number: 5, titleKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP5_TITLE', descKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP5_DESC' },
    { number: 6, titleKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP6_TITLE', descKey: 'NUCLEAIRE_INFO.FONCTIONNEMENT.STEP6_DESC' },
  ];

  /** Section CO₂ : facteurs d'émission sur le cycle de vie (voir src/app/co2.ts). */
  readonly moyensCo2 = MOYENS_CO2;
  readonly sourceEdf = SOURCE_CO2_EDF;
  readonly sourceGiec = SOURCE_CO2_GIEC;
  private readonly co2Max = Math.max(...MOYENS_CO2.map(m => m.g));

  /**
   * Chiffres clés : parc en service et état « en ce moment », calculés depuis
   * les fichiers du site à l'ouverture de la page (voir DatasetService.getChiffresParc).
   */
  readonly chiffres$: Observable<ChiffresParc>;
  readonly co2FacteurG = CO2_NUCLEAIRE_G_KWH;

  /**
   * Part du nucléaire dans la production d'électricité française : non
   * calculable avec nos données (production des autres filières absente).
   * Valeur du Bilan électrique RTE, à mettre à jour chaque année (février).
   */
  readonly partNucleaire = {
    pourcent: 68,     // 68,1 % : 373,0 TWh sur 547,5 TWh produits en France
    twh: 373,
    annee: 2025,
    url: 'https://assets.rte-france.com/prod/public/2026-02/Bilan-electrique-2025-principaux-resultats.pdf'
  };

  constructor(public translate: TranslateService, datasetService: DatasetService) {
    this.chiffres$ = datasetService.getChiffresParc();
  }

  /** Largeur de la barre en % de la plus grande valeur (au moins 0,6 % pour rester visible). */
  largeur(g: number): number {
    return Math.max(0.6, (g / this.co2Max) * 100);
  }

  /** Combien de fois un moyen de production émet plus que le parc nucléaire d'EDF. */
  rapport(cle: string): number {
    const m = MOYENS_CO2.find(x => x.cle === cle);
    const nuc = MOYENS_CO2.find(x => x.cle === 'NUCLEAIRE_EDF');
    return m && nuc ? m.g / nuc.g : 0;
  }
}

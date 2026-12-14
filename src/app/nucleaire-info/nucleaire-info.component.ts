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
//   | translate. Ce composant TypeScript ne contient donc aucune
//   logique de données : il se limite à déclarer la liste des étapes
//   (steps) qui est itérée dans le template avec *ngFor.
// ============================================================

import { Component } from '@angular/core';
import { CommonModule, registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import localeEn from '@angular/common/locales/en';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { MOYENS_CO2, SOURCE_CO2_EDF, SOURCE_CO2_GIEC } from '../co2';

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

  constructor(public translate: TranslateService) {}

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

// ============================================================
// co2.ts
// Facteurs d'émission de CO₂ sur le cycle de vie (gCO₂e/kWh), avec leurs sources.
// Utilisé par la fiche centrale (émissions annuelles) et par la page
// pédagogique (comparaison des moyens de production).
//
// Cycle de vie : construction, extraction et préparation du combustible,
// exploitation, démantèlement et gestion des déchets. Ce n'est pas le CO₂ émis
// par la cheminée : une centrale nucléaire n'en émet pas en fonctionnement.
// ============================================================

import { SourceInfo } from './srvices/dataset.service';

/**
 * Parc nucléaire d'EDF en France : 4 gCO₂e/kWh.
 * Analyse de cycle de vie EDF (2022, données 2019, normes ISO 14040/14044, revue
 * par un panel indépendant). Valeur exacte 3,7 g, fourchette 2,9 à 4,6 g ;
 * EDF communique la valeur arrondie de 4 g.
 */
export const CO2_NUCLEAIRE_G_KWH = 4;

export const SOURCE_CO2_EDF: SourceInfo = {
  texte: "EDF, analyse de cycle de vie du kWh nucléaire (2022, données 2019) : 4 gCO₂e/kWh",
  url: 'https://www.edf.fr/groupe-edf/produire-une-energie-respectueuse-du-climat/lenergie-nucleaire/notre-vision/analyse-cycle-de-vie-du-kwh-nucleaire-dedf',
  date: null,
};

/** GIEC, 5e rapport (2014), groupe III, annexe III, tableau A.III.2 : valeurs médianes. */
export const SOURCE_CO2_GIEC: SourceInfo = {
  texte: "GIEC, 5e rapport d'évaluation (2014), groupe de travail III, annexe III, tableau A.III.2 (médianes du cycle de vie)",
  url: 'https://www.ipcc.ch/site/assets/uploads/2018/02/ipcc_wg3_ar5_annex-iii.pdf',
  date: null,
};

/** Charbon, médiane GIEC : sert de point de comparaison dans la fiche. */
export const CO2_CHARBON_G_KWH = 820;

export interface MoyenCo2 {
  cle: string;            // clé i18n : NUCLEAIRE_INFO.CO2.MOYENS.<cle>
  g: number;              // gCO₂e/kWh
  source: 'edf' | 'giec';
  nucleaire?: boolean;    // mis en évidence
}

/** Du plus émetteur au moins émetteur. */
export const MOYENS_CO2: MoyenCo2[] = [
  { cle: 'CHARBON',        g: 820, source: 'giec' },
  { cle: 'GAZ',            g: 490, source: 'giec' },
  { cle: 'BIOMASSE',       g: 230, source: 'giec' },
  { cle: 'PV_SOL',         g: 48,  source: 'giec' },
  { cle: 'PV_TOIT',        g: 41,  source: 'giec' },
  { cle: 'GEOTHERMIE',     g: 38,  source: 'giec' },
  { cle: 'HYDRAULIQUE',    g: 24,  source: 'giec' },
  { cle: 'NUCLEAIRE_GIEC', g: 12,  source: 'giec', nucleaire: true },
  { cle: 'EOLIEN_MER',     g: 12,  source: 'giec' },
  { cle: 'EOLIEN_TERRE',   g: 11,  source: 'giec' },
  { cle: 'NUCLEAIRE_EDF',  g: CO2_NUCLEAIRE_G_KWH, source: 'edf', nucleaire: true },
];

/** The parts of the Flat Biodata with their own editor page (/profile/edit/<part>). */
export const PARTS = [
  'basics',
  'budget',
  'anchor',
  'areas',
  'habits',
  'scenarios',
  'photos',
] as const;
export type Part = (typeof PARTS)[number];

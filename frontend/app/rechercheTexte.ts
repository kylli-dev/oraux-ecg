// Recherche dans les listes (nom, prénom, e-mail, code…) : chaque mot tapé doit apparaître,
// dans n'importe quel ordre et sans tenir compte des accents ni des majuscules. « jean dupont »,
// « dupont jean » ou « dup je » trouvent Jean DUPONT ; « héloïse » se trouve en tapant « heloise ».
export const normaliserRecherche = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function contientMots(texte: string, recherche: string): boolean {
  const mots = normaliserRecherche(recherche).split(/\s+/).filter(Boolean);
  if (mots.length === 0) return true;
  const t = normaliserRecherche(texte);
  return mots.every((m) => t.includes(m));
}

"use client";

// Encadré de contacts (message-type éditable dans l'admin, Paramétrages > Messages-type),
// partagé par l'espace surveillant (« Contacts utiles ») et l'espace candidat (« Contact »).
// Les numéros de téléphone et les adresses e-mail du texte deviennent cliquables.

import { useEffect, useState } from "react";
import { Phone } from "lucide-react";
import { RED } from "./ui";
import { nettoyerHtml } from "./nettoyerHtml";

// 06 12 34 56 78, 06.12.34.56.78, 0612345678, +33 6 12 34 56 78
const TELEPHONE = /(?:\+33\s?|0)[1-9](?:[\s.-]?\d{2}){4}/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

// Transforme les numéros et adresses présents dans le texte (hors liens existants) en liens
function rendreCliquable(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const racine = doc.body.firstElementChild!;
  const textes: Text[] = [];
  const parcours = doc.createTreeWalker(racine, NodeFilter.SHOW_TEXT);
  while (parcours.nextNode()) {
    const t = parcours.currentNode as Text;
    if (!t.parentElement?.closest("a")) textes.push(t);
  }
  const motif = new RegExp(`${TELEPHONE.source}|${EMAIL.source}`, "g");
  for (const t of textes) {
    const valeur = t.textContent ?? "";
    const trouves = [...valeur.matchAll(motif)];
    if (!trouves.length) continue;
    const morceaux = doc.createDocumentFragment();
    let pos = 0;
    for (const m of trouves) {
      morceaux.append(valeur.slice(pos, m.index));
      const a = doc.createElement("a");
      a.href = m[0].includes("@") ? `mailto:${m[0]}` : `tel:${m[0].replace(/[\s.-]/g, "")}`;
      a.textContent = m[0];
      morceaux.append(a);
      pos = m.index! + m[0].length;
    }
    morceaux.append(valeur.slice(pos));
    t.replaceWith(morceaux);
  }
  return racine.innerHTML;
}

// Charge le contenu (corps_html) depuis `url` ; null tant qu'il n'est pas chargé ou s'il est
// vide (modèle jamais enregistré par un admin, ou vidé)
export function useContenuContacts(url: string, tokenKey: string): { html: string | null; charge: boolean } {
  const [etat, setEtat] = useState<{ html: string | null; charge: boolean }>({ html: null, charge: false });
  useEffect(() => {
    const token = sessionStorage.getItem(tokenKey);
    if (!token) return;
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const propre = nettoyerHtml(d?.corps_html ?? "").trim();
        // Contenu vide (éditeur vidé : « <p></p> ») → rien à afficher
        const div = document.createElement("div");
        div.innerHTML = propre;
        setEtat({ html: div.textContent?.trim() ? rendreCliquable(propre) : null, charge: true });
      })
      .catch(() => setEtat({ html: null, charge: true }));
  }, [url, tokenKey]);
  return etat;
}

export function EncadreContacts({ html, titre, className = "" }: { html: string; titre: string; className?: string }) {
  return (
    <div className={`bg-white border border-black/5 shadow-sm rounded-2xl p-5 text-sm text-gray-800 ${className}`}>
      <p className="font-semibold text-gray-900 mb-3 flex items-center gap-3">
        <span
          className="flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-lg"
          style={{ backgroundColor: RED + "14", color: RED }}
        >
          <Phone className="h-4 w-4" />
        </span>
        {titre}
      </p>
      <div
        className="[&_ul]:list-disc [&_ul]:list-inside [&_ul]:space-y-1 [&_ol]:list-decimal [&_ol]:list-inside [&_ol]:space-y-1 [&_a]:underline [&_a]:font-semibold [&_a]:text-[#C62828] [&_p+p]:mt-2"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

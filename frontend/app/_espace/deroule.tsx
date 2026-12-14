"use client";

// Déroulé d'une journée (heure, candidat, salle) affiché sur l'accueil des espaces
// examinateur et surveillant, sous la carte de bienvenue : on voit sa journée sans ouvrir
// le planning. Même style de carte que le reste des espaces.

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { RED } from "./ui";

export type LigneDeroule = {
  id: number;
  heure: string;          // « 09:00 »
  candidat: string;       // « Prénom Nom »
  detail: string;         // « Salle 1003 », « Maths · salle 1003 »…
  absent?: boolean;
  enCours?: boolean;
};

// Lignes montrées à l'accueil ; le reste est dans le planning
const LIGNES_MAX = 8;

export function DerouleJournee({ titre, lignes, href, lienLabel, className = "" }: {
  titre: string;
  lignes: LigneDeroule[];
  href: string;
  lienLabel: string;
  className?: string;
}) {
  if (lignes.length === 0) return null;
  const visibles = lignes.slice(0, LIGNES_MAX);
  const reste = lignes.length - visibles.length;
  return (
    <div className={`rounded-2xl bg-white border border-black/5 shadow-sm overflow-hidden ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-gray-100">
        <h2 className="text-base font-bold text-gray-900 first-letter:uppercase">{titre}</h2>
        <span className="text-sm text-gray-800">
          {lignes.length} candidat{lignes.length > 1 ? "s" : ""}
        </span>
      </div>
      <ol className="divide-y divide-gray-100">
        {visibles.map((l) => (
          <li
            key={l.id}
            className={`grid grid-cols-[3.5rem_1fr] sm:grid-cols-[3.5rem_1fr_auto] items-baseline gap-x-4 px-5 py-2.5 text-sm ${l.enCours ? "bg-red-50/60" : ""}`}
          >
            <span className="tabular-nums font-bold text-gray-900">{l.heure}</span>
            <span className={`min-w-0 truncate font-semibold ${l.absent ? "text-amber-800 line-through" : "text-gray-900"}`}>
              {l.candidat}
              {l.enCours && <span className="ml-2 text-xs font-semibold no-underline" style={{ color: RED }}>en cours</span>}
            </span>
            <span className="col-start-2 sm:col-start-3 text-gray-800 sm:whitespace-nowrap">{l.detail}</span>
          </li>
        ))}
      </ol>
      <Link
        href={href}
        className="group flex items-center justify-between gap-2 px-5 py-3 border-t border-gray-100 text-sm font-semibold hover:bg-gray-50 transition"
        style={{ color: RED }}
      >
        {reste > 0 ? `Voir les ${reste} autre${reste > 1 ? "s" : ""} dans ${lienLabel}` : `Ouvrir ${lienLabel}`}
        <ChevronRight className="h-4 w-4 shrink-0 group-hover:translate-x-0.5 transition" />
      </Link>
    </div>
  );
}

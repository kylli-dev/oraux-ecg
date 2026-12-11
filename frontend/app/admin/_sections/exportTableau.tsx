"use client";

// Exports « tableau » de l'admin : les lignes sont calculées à l'écran (filtres compris) et
// servent à la fois au CSV (ouvert par Excel) et au PDF (mis en page par le serveur).

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Download, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { useToast } from "../Toast";
import { Btn } from "./commun";

export type DonneesExport = {
  nom: string; // nom de fichier, sans extension
  titre: string;
  sousTitre?: string;
  entetes: string[];
  lignes: (string | number | null | undefined)[][];
};

export const jjmmaaaa = (d: string) => d.split("-").reverse().join("/");

function telecharger(blob: Blob, nomFichier: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = nomFichier;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// CSV (séparateur « ; » + BOM : s'ouvre directement dans Excel en français)
export function telechargerCsv(nomFichier: string, entetes: string[], lignes: DonneesExport["lignes"]) {
  const cell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const contenu = [entetes.map(cell).join(";"), ...lignes.map((l) => l.map(cell).join(";"))].join("\r\n");
  telecharger(new Blob(["﻿" + contenu], { type: "text/csv;charset=utf-8" }), nomFichier);
}

// PDF généré par le serveur à partir des lignes affichées (tableau paysage, en-tête rouge)
export async function telechargerPdf(d: DonneesExport) {
  const res = await fetch("/api/backend/surveillants/export-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      titre: d.titre,
      sous_titre: d.sousTitre ?? null,
      entetes: d.entetes,
      lignes: d.lignes.map((l) => l.map((v) => String(v ?? ""))),
      nom_fichier: d.nom,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail ?? "Erreur lors de la génération du PDF");
  }
  telecharger(await res.blob(), `${d.nom}.pdf`);
}

// Deux boutons : Excel (CSV) et PDF, sur les mêmes données
export function BoutonsExport({ disabled, donnees, small }: { disabled?: boolean; donnees: () => DonneesExport; small?: boolean }) {
  const toast = useToast();
  const [pdfEnCours, setPdfEnCours] = useState(false);
  return (
    <>
      <Btn
        label="Excel"
        icon={Download}
        small={small}
        variant="ghost"
        disabled={disabled}
        onClick={() => { const d = donnees(); telechargerCsv(`${d.nom}.csv`, d.entetes, d.lignes); }}
      />
      <Btn
        label={pdfEnCours ? "PDF…" : "PDF"}
        icon={pdfEnCours ? Loader2 : FileText}
        small={small}
        variant="ghost"
        disabled={disabled || pdfEnCours}
        onClick={async () => {
          setPdfEnCours(true);
          try { await telechargerPdf(donnees()); }
          catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
          finally { setPdfEnCours(false); }
        }}
      />
    </>
  );
}

// Un seul bouton « Exporter » qui ouvre le choix du format (Excel ou PDF)
export function MenuExport({ disabled, donnees, label = "Exporter" }: { disabled?: boolean; donnees: () => DonneesExport; label?: string }) {
  const toast = useToast();
  const [ouvert, setOuvert] = useState(false);
  const [enCours, setEnCours] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Fermeture au clic à l'extérieur ou sur Échap
  useEffect(() => {
    if (!ouvert) return;
    const clic = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOuvert(false); };
    const touche = (e: KeyboardEvent) => { if (e.key === "Escape") setOuvert(false); };
    document.addEventListener("mousedown", clic);
    document.addEventListener("keydown", touche);
    return () => { document.removeEventListener("mousedown", clic); document.removeEventListener("keydown", touche); };
  }, [ouvert]);

  async function exporter(format: "csv" | "pdf") {
    setOuvert(false);
    const d = donnees();
    if (format === "csv") { telechargerCsv(`${d.nom}.csv`, d.entetes, d.lignes); return; }
    setEnCours(true);
    try { await telechargerPdf(d); }
    catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setEnCours(false); }
  }

  const item = "w-full flex items-center gap-2 px-3 py-2 text-sm text-gray-900 hover:bg-black/5 text-left";
  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOuvert((o) => !o)}
        disabled={disabled || enCours}
        aria-haspopup="menu"
        aria-expanded={ouvert}
        className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-black/15 bg-white text-gray-900 hover:bg-black/5 transition disabled:opacity-40"
      >
        {enCours ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        {enCours ? "Génération…" : label}
        <ChevronDown className="h-3.5 w-3.5" />
      </button>
      {ouvert && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-black/10 bg-white shadow-lg py-1">
          <button role="menuitem" type="button" className={item} onClick={() => exporter("csv")}>
            <FileSpreadsheet className="h-4 w-4 text-emerald-700" /> Excel (.csv)
          </button>
          <button role="menuitem" type="button" className={item} onClick={() => exporter("pdf")}>
            <FileText className="h-4 w-4 text-[#C62828]" /> PDF
          </button>
        </div>
      )}
    </div>
  );
}

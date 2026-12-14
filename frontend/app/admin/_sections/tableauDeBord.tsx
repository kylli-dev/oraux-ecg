"use client";

import React, { useState, useEffect } from "react";
import {
  Users,
  GraduationCap,
  BarChart3,
  BookOpen,
  TrendingUp,
  CheckCircle2,
  Clock,
  RotateCw,
  ChevronRight,
} from "lucide-react";
import { Btn, Planning, SectionKey, STATUT_BADGE, Spinner, get, memoriserPlanning, planningMemorise, erreurChargement } from "./commun";

type DashboardData = {
  planning_id: number;
  planning_nom: string;
  total_epreuves: number;
  by_statut: Record<string, number>;
  taux_attribution: number;
  libres: number;
  attribuees: number;
  total_candidats: number;
  candidats_avec_epreuve: number;
  total_examinateurs: number;
  examinateurs_avec_epreuve: number;
  by_matiere: { matiere: string; count: number }[];
  by_date: { date: string; count: number }[];
};
const libelleStatut = (statut: string) => STATUT_BADGE[statut]?.[1] ?? statut;

// Couleurs des barres : mêmes teintes que les badges de statut (STATUT_BADGE, commun.tsx)
const COULEUR_STATUT: Record<string, string> = {
  LIBRE: "#16A34A",         // vert
  PRERESERVEE: "#D97706",   // ambre
  ATTRIBUEE: "#2563EB",     // bleu (« Réservé »)
  EN_EVALUATION: "#CA8A04", // jaune
  FINALISEE: "#9333EA",     // violet
  ABSENT: "#DC2626",        // rouge
  ANNULEE: "#F87171",       // rouge clair
  CREE: "#4B5563",          // gris
};
// Ordre fixe, du cycle de vie d'un créneau ; statuts inconnus à la fin
const ORDRE_STATUT = ["LIBRE", "PRERESERVEE", "ATTRIBUEE", "EN_EVALUATION", "FINALISEE", "ABSENT", "ANNULEE", "CREE"];
const rangStatut = (s: string) => {
  const i = ORDRE_STATUT.indexOf(s);
  return i === -1 ? ORDRE_STATUT.length : i;
};


// ── Tableau de bord ─────────────────────────────────────────────────────────────
const RED = "#C62828";

// Barre de remplissage : largeur animée par transform (scaleX), seulement quand la valeur
// change (changement de planning) ; aucune animation si l'utilisateur réduit les mouvements
function Barre({ pct, color = RED, fine = false }: { pct: number; color?: string; fine?: boolean }) {
  return (
    <div className={`flex-1 ${fine ? "h-1" : "h-1.5"} bg-black/8 rounded-full overflow-hidden`}>
      <div
        className="h-full w-full rounded-full origin-left transition-transform duration-[250ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
        style={{ transform: `scaleX(${Math.min(100, Math.max(0, pct)) / 100})`, backgroundColor: color }}
      />
    </div>
  );
}

// Carte chiffrée cliquable : ouvre l'onglet correspondant
function StatCard({
  label,
  value,
  sub,
  ratio,
  icon: Icon,
  onClick,
}: {
  label: string;
  value: string | number;
  sub?: string;
  ratio?: number; // 0-100 : mini-barre sous le sous-titre
  icon: React.ElementType;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={onClick ? `Ouvrir ${label}` : undefined}
      className="group w-full text-left bg-white rounded-xl shadow-sm p-5 flex items-start gap-4 transition-[transform,box-shadow] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C62828]/40 hover:shadow-md"
    >
      <div className="h-10 w-10 rounded-lg grid place-items-center shrink-0" style={{ backgroundColor: RED + "15" }}>
        <Icon className="h-5 w-5" style={{ color: RED }} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-2xl font-bold tracking-tight tabular-nums">{value}</div>
        <div className="text-xs font-medium text-gray-800 mt-0.5">{label}</div>
        {sub && <div className="text-xs text-gray-700 mt-0.5 tabular-nums">{sub}</div>}
        {ratio !== undefined && <div className="mt-2 flex"><Barre pct={ratio} fine /></div>}
      </div>
      {onClick && <ChevronRight className="h-4 w-4 text-gray-700 shrink-0 self-center opacity-60 group-hover:opacity-100 transition-opacity" />}
    </button>
  );
}

function ProgressBar({ value, max, color = RED }: { value: number; max: number; color?: string }) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <Barre pct={pct} color={color} />
      <span className="text-xs text-gray-700 w-9 text-right tabular-nums">{pct}%</span>
    </div>
  );
}

// Défilement horizontal : fondu sur le bord qui cache encore des colonnes
function useFonduDefilement() {
  const [el, setEl] = useState<HTMLDivElement | null>(null); // ref par callback
  const [bords, setBords] = useState({ gauche: false, droite: false });
  useEffect(() => {
    if (!el) return;
    const maj = () => setBords({
      gauche: el.scrollLeft > 1,
      droite: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
    });
    maj();
    el.addEventListener("scroll", maj, { passive: true });
    const ro = new ResizeObserver(maj);
    ro.observe(el);
    return () => { el.removeEventListener("scroll", maj); ro.disconnect(); };
  }, [el]);
  const masque = `linear-gradient(to right, ${bords.gauche ? "transparent, black 32px" : "black"}, ${bords.droite ? "black calc(100% - 32px), transparent" : "black"})`;
  return { ref: setEl, style: { maskImage: masque, WebkitMaskImage: masque } as React.CSSProperties };
}

const pourcent = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

export function DashboardSection({ onNavigate }: { onNavigate?: (s: SectionKey) => void } = {}) {
  const { ref: refDefilement, style: styleDefilement } = useFonduDefilement();
  const [plannings, setPlannings] = useState<Planning[]>([]);
  const [selectedPlanningId, setSelectedPlanningId] = useState<number | null>(null);
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [erreur, setErreur] = useState(false);
  const [essai, setEssai] = useState(0);

  useEffect(() => {
    get<Planning[]>("plannings/").then((ps) => {
      setPlannings(ps);
      if (ps.length > 0) setSelectedPlanningId(planningMemorise(ps) ?? ps[0].id);
    }).catch(erreurChargement);
  }, []);
  useEffect(() => memoriserPlanning(selectedPlanningId), [selectedPlanningId]);

  useEffect(() => {
    if (!selectedPlanningId) return;
    // Les données affichées restent visibles (atténuées) pendant le chargement du planning suivant
    let annule = false;
    setLoading(true);
    setErreur(false);
    get<DashboardData>(`plannings/${selectedPlanningId}/dashboard`)
      .then((d) => { if (!annule) setData(d); })
      .catch(() => { if (!annule) { setData(null); setErreur(true); } })
      .finally(() => { if (!annule) setLoading(false); });
    return () => { annule = true; };
  }, [selectedPlanningId, essai]);

  const statuts = data
    ? Object.entries(data.by_statut).sort(([a], [b]) => rangStatut(a) - rangStatut(b))
    : [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <BarChart3 className="h-5 w-5 text-[#C62828]" />
          <h2 className="text-lg font-semibold">Tableau de bord</h2>
        </div>
        <div className="flex items-center gap-2">
          {loading && data && <Spinner />}
          <select
            aria-label="Planning"
            className="border border-black/15 rounded-lg px-3 py-2 text-sm bg-white text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C62828]/40"
            value={selectedPlanningId ?? ""}
            onChange={(e) => setSelectedPlanningId(e.target.value ? Number(e.target.value) : null)}
          >
            {plannings.map((p) => (
              <option key={p.id} value={p.id}>{p.nom}</option>
            ))}
          </select>
        </div>
      </div>

      {loading && !data && <div className="text-center py-12"><Spinner /></div>}

      {!loading && erreur && (
        <div className="bg-white rounded-xl shadow-sm p-10 text-center space-y-3">
          <p className="text-sm text-gray-900">Impossible de charger le tableau de bord.</p>
          <Btn label="Réessayer" icon={RotateCw} small variant="ghost" onClick={() => setEssai((n) => n + 1)} />
        </div>
      )}

      {data && data.total_epreuves === 0 && (
        <div className={`bg-white rounded-xl shadow-sm p-10 text-center text-sm text-gray-900 transition-opacity duration-200 ${loading ? "opacity-50" : ""}`}>
          Aucune épreuve générée pour ce planning.
        </div>
      )}

      {data && data.total_epreuves > 0 && (
        <div className={`space-y-6 transition-opacity duration-200 ${loading ? "opacity-50" : ""}`} aria-busy={loading}>
          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard label="Épreuves totales" value={data.total_epreuves} icon={BookOpen}
              onClick={onNavigate && (() => onNavigate("plannings"))} />
            <StatCard
              label="Taux d'attribution"
              value={`${data.taux_attribution}%`}
              sub={`${data.attribuees} / ${data.total_epreuves} réservées`}
              ratio={data.taux_attribution}
              icon={TrendingUp}
              onClick={onNavigate && (() => onNavigate("plannings"))}
            />
            <StatCard
              label="Candidats"
              value={data.total_candidats}
              sub={`${data.candidats_avec_epreuve} / ${data.total_candidats} inscrits`}
              ratio={pourcent(data.candidats_avec_epreuve, data.total_candidats)}
              icon={Users}
              onClick={onNavigate && (() => onNavigate("candidats"))}
            />
            <StatCard
              label="Examinateurs"
              value={data.total_examinateurs}
              sub={`${data.examinateurs_avec_epreuve} / ${data.total_examinateurs} assignés`}
              ratio={pourcent(data.examinateurs_avec_epreuve, data.total_examinateurs)}
              icon={GraduationCap}
              onClick={onNavigate && (() => onNavigate("examinateurs"))}
            />
          </div>

          {/* Statuts + Matières */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Statuts */}
            <div className="bg-white rounded-xl shadow-sm p-5">
              <h3 className="text-sm font-semibold mb-4 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-gray-700" />
                Répartition par statut
              </h3>
              <div className="space-y-3">
                {statuts.map(([statut, count]) => (
                  <div key={statut}>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium">{libelleStatut(statut)}</span>
                      <span className="text-gray-700 tabular-nums">{count}</span>
                    </div>
                    <ProgressBar value={count} max={data.total_epreuves} color={COULEUR_STATUT[statut] ?? "#4B5563"} />
                  </div>
                ))}
              </div>
            </div>

            {/* Matières */}
            <div className="bg-white rounded-xl shadow-sm p-5">
              <h3 className="text-sm font-semibold mb-4 flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-gray-700" />
                Épreuves par matière
              </h3>
              <div className="space-y-3">
                {data.by_matiere.map(({ matiere, count }) => (
                  <div key={matiere}>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium">{matiere}</span>
                      <span className="text-gray-700 tabular-nums">{count}</span>
                    </div>
                    <ProgressBar value={count} max={data.total_epreuves} color="#C62828" />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Calendrier */}
          {data.by_date.length > 0 && (
            <div className="bg-white rounded-xl shadow-sm p-5">
              <h3 className="text-sm font-semibold mb-4 flex items-center gap-2">
                <Clock className="h-4 w-4 text-gray-700" />
                Épreuves par jour
              </h3>
              <div ref={refDefilement} style={styleDefilement} className="flex items-end gap-2 overflow-x-auto pb-2">
                {(() => {
                  const max = Math.max(...data.by_date.map((d) => d.count));
                  return data.by_date.map(({ date, count }) => (
                    <div key={date} className="flex flex-col items-center gap-1 min-w-[52px]">
                      <span className="text-xs text-gray-800 font-medium tabular-nums">{count}</span>
                      <div
                        className="w-8 rounded-t"
                        style={{ height: `${Math.max(4, Math.round((count / max) * 80))}px`, backgroundColor: "#C62828" }}
                      />
                      <span className="mt-1 text-center text-[11px] leading-tight text-gray-800 whitespace-nowrap tabular-nums">
                        {new Date(date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short" })}
                        <br />
                        {new Date(date + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}
                      </span>
                    </div>
                  ));
                })()}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

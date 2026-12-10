"use client";

// « Remplacer l'examinateur » (Examinateurs > Affectation aux épreuves) : pour une journée,
// propose les examinateurs de la même matière libres et disponibles sur tous ses créneaux
// restants, puis les leur réaffecte en une fois (routes examinateurs/{id}/remplacants et
// examinateurs/{id}/remplacer). Les créneaux déjà terminés ne bougent pas.

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, UserCog } from "lucide-react";
import { useToast } from "../Toast";
import { Modal, get, post } from "./commun";

type EpreuveARemplacer = {
  id: number; matiere: string; heure_debut: string; heure_fin: string;
  salle_intitule: string | null; avec_candidat: boolean;
};
type Remplacant = {
  id: number; nom: string; prenom: string; matieres: string[];
  empechements: string[];
  rattache: boolean | null; // true actif sur le planning, false inactif, null non associé
  conflits_etablissement: string[];
};
type Bilan = { epreuves: EpreuveARemplacer[]; matieres: string[]; remplacants: Remplacant[] };

const libJour = (d: string) =>
  new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

export function RemplacerExaminateurModal({
  planningId, examinateur, dates, dateInitiale, onClose, onFait,
}: {
  planningId: number;
  examinateur: { id: number; nom: string; prenom: string };
  dates: string[]; // journées où il a encore des créneaux dans ce planning
  dateInitiale: string;
  onClose: () => void;
  onFait: () => void;
}) {
  const toast = useToast();
  const [date, setDate] = useState(dateInitiale);
  const [bilan, setBilan] = useState<Bilan | null>(null);
  const [chargement, setChargement] = useState(false);
  const [choix, setChoix] = useState<number | null>(null);
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => {
    if (!date) return;
    let annule = false;
    setChargement(true);
    setBilan(null);
    setChoix(null);
    get<Bilan>(`examinateurs/${examinateur.id}/remplacants?date=${date}&planning_id=${planningId}`)
      .then((b) => { if (!annule) setBilan(b); })
      .catch((e: unknown) => { if (!annule) toast.error(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!annule) setChargement(false); });
    return () => { annule = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast : pas une dépendance
  }, [date, examinateur.id, planningId]);

  const libres = bilan?.remplacants.filter((r) => r.empechements.length === 0) ?? [];
  const bloques = bilan?.remplacants.filter((r) => r.empechements.length > 0) ?? [];
  const retenu = libres.find((r) => r.id === choix) ?? null;

  async function valider() {
    if (!retenu || !bilan) return;
    setEnvoi(true);
    try {
      const res = await post<{ remplacees: number }>(`examinateurs/${examinateur.id}/remplacer`, {
        date, planning_id: planningId, remplacant_id: retenu.id,
      });
      toast.success(`${retenu.prenom} ${retenu.nom} reprend ${res.remplacees} créneau${res.remplacees > 1 ? "x" : ""} le ${libJour(date)}`);
      onFait();
      onClose();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setEnvoi(false);
    }
  }

  const badgeRattache = (r: Remplacant) =>
    r.rattache === true ? null : (
      <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-900">
        {r.rattache === false ? "Inactif sur ce planning" : "Non associé au planning"}
      </span>
    );

  return (
    <Modal open onClose={onClose} title={`Remplacer ${examinateur.prenom} ${examinateur.nom}`} wide>
      <div className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-gray-800 mb-1">Journée</label>
          <select
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 capitalize focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
          >
            {dates.map((d) => <option key={d} value={d}>{libJour(d)}</option>)}
          </select>
        </div>

        {chargement && (
          <div className="flex items-center gap-2 text-sm text-gray-900"><Loader2 className="h-4 w-4 animate-spin" /> Recherche des remplaçants…</div>
        )}

        {bilan && bilan.epreuves.length === 0 && (
          <p className="text-sm text-gray-900">Aucun créneau restant à remplacer ce jour-là (ils sont peut-être déjà terminés).</p>
        )}

        {bilan && bilan.epreuves.length > 0 && (
          <>
            <div className="rounded-xl border bg-gray-50 px-3 py-2.5 text-sm text-gray-900">
              <p className="font-semibold mb-1">
                {bilan.epreuves.length} créneau{bilan.epreuves.length > 1 ? "x" : ""} à reprendre ({bilan.matieres.join(", ")})
              </p>
              <p className="text-xs text-gray-800 leading-relaxed">
                {bilan.epreuves.map((e) => `${e.heure_debut}–${e.heure_fin}${e.salle_intitule ? ` (salle ${e.salle_intitule})` : ""}${e.avec_candidat ? "" : " sans candidat"}`).join(" · ")}
              </p>
            </div>

            {libres.length === 0 ? (
              <p className="flex items-start gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                Aucun examinateur de {bilan.matieres.join(", ")} n&apos;est libre et disponible sur tous ces créneaux.
                Vous pouvez répartir les créneaux à la main ci-dessous, examinateur par examinateur.
              </p>
            ) : (
              <div>
                <p className="text-xs font-medium text-gray-800 uppercase tracking-wide mb-1.5">Libres et disponibles</p>
                <div className="space-y-1.5">
                  {libres.map((r) => (
                    <label
                      key={r.id}
                      className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 cursor-pointer transition ${choix === r.id ? "border-[#C62828] bg-red-50/40" : "hover:bg-gray-50"}`}
                    >
                      <input type="radio" name="remplacant" checked={choix === r.id} onChange={() => setChoix(r.id)} className="mt-1 accent-[#C62828]" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-gray-900">{r.prenom} {r.nom}</span>
                          <span className="text-xs text-gray-800">{r.matieres.join(", ")}</span>
                          {badgeRattache(r)}
                        </div>
                        {r.conflits_etablissement.length > 0 && (
                          <p className="mt-1 flex items-center gap-1 text-xs font-medium text-amber-900">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            Même établissement que {r.conflits_etablissement.join(", ")}
                          </p>
                        )}
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {bloques.length > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-800 uppercase tracking-wide mb-1.5">Même matière, mais pas disponibles</p>
                <ul className="space-y-1 text-sm text-gray-900">
                  {bloques.map((r) => (
                    <li key={r.id} className="rounded-lg bg-gray-50 px-3 py-1.5">
                      <span className="font-medium">{r.prenom} {r.nom}</span>
                      <span className="text-gray-800"> — {r.empechements.join(" ; ")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="px-3 py-2 text-sm font-medium text-gray-900 rounded-lg hover:bg-black/5">
            Annuler
          </button>
          <button
            onClick={valider}
            disabled={!retenu || envoi}
            className="flex items-center gap-1.5 px-4 py-2 bg-[#C62828] text-white text-sm font-semibold rounded-lg hover:bg-[#B71C1C] transition disabled:opacity-50"
          >
            {envoi ? <Loader2 className="h-4 w-4 animate-spin" /> : retenu ? <CheckCircle2 className="h-4 w-4" /> : <UserCog className="h-4 w-4" />}
            {retenu
              ? `Remplacer par ${retenu.prenom} ${retenu.nom} (${bilan?.epreuves.length ?? 0} créneau${(bilan?.epreuves.length ?? 0) > 1 ? "x" : ""})`
              : "Choisissez un remplaçant"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

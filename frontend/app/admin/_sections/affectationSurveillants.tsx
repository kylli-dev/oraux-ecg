"use client";

// Surveillants > Affectation : on choisit un surveillant, on filtre les créneaux du planning
// et on l'affecte (1er ou 2e surveillant) ou le retire en une fois sur les créneaux cochés.
// Les chevauchements (créneaux simultanés dans deux salles différentes) sont signalés.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, UserCheck, UserMinus } from "lucide-react";
import { useConfirm, useToast } from "../Toast";
import { Btn, Empty, EpreuveFlat, Field, Select, Spinner, get, post, useFiltre } from "./commun";
import { DonneesExport, MenuExport, jjmmaaaa } from "./exportTableau";

type SurveillantLite = {
  id: number;
  nom: string;
  prenom: string;
  actif: boolean;
  actif_planning?: boolean | null;
};

const hm = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
const jour = (d: string) =>
  new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit" });
const nomComplet = (nom?: string | null, prenom?: string | null) => (nom ? `${nom} ${prenom ?? ""}`.trim() : "");

// ── Décompte (export) ─────────────────────────────────────────────────────────
// L'export sert de décompte pour les surveillants. Un créneau est « passé » quand il est
// terminé (date + heure de fin dépassées) et que son candidat n'a pas été déclaré absent.
// Temps surveillé d'un créneau : du début de la préparation à la fin de l'épreuve.
// Heures cumulées : créneaux passés, en fusionnant ceux qui se recouvrent le même jour
// (un surveillant qui suit plusieurs candidats en même temps n'est compté qu'une fois).

const debutSurveillance = (e: EpreuveFlat) => hm(e.heure_debut) - (e.preparation_minutes ?? 0);
const finie = (e: EpreuveFlat, maintenant: Date) => new Date(`${e.date}T${e.heure_fin.slice(0, 5)}:00`) <= maintenant;
const statutPassage = (e: EpreuveFlat, maintenant: Date) =>
  !e.candidat_id ? "Sans candidat" : e.statut === "ABSENT" ? "Absent" : finie(e, maintenant) ? "Passé" : "À venir";
const duree = (min: number) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;

function minutesCumulees(eps: EpreuveFlat[]): number {
  const parJour = new Map<string, [number, number][]>();
  for (const e of eps) {
    const l = parJour.get(e.date) ?? [];
    l.push([debutSurveillance(e), hm(e.heure_fin)]);
    parJour.set(e.date, l);
  }
  let total = 0;
  for (const intervalles of parJour.values()) {
    intervalles.sort((a, b) => a[0] - b[0]);
    let [deb, fin] = intervalles[0];
    for (const [d, f] of intervalles.slice(1)) {
      if (d <= fin) fin = Math.max(fin, f);
      else { total += fin - deb; [deb, fin] = [d, f]; }
    }
    total += fin - deb;
  }
  return total;
}

function lignesDecompte(eps: EpreuveFlat[], survId: number | null): Pick<DonneesExport, "entetes" | "lignes"> {
  const maintenant = new Date();
  const lignes: DonneesExport["lignes"] = eps.map((e) => [
    jjmmaaaa(e.date), `${e.heure_debut.slice(0, 5)}–${e.heure_fin.slice(0, 5)}`, e.matiere,
    e.salle_intitule ?? "", e.salle_preparation_intitule ?? "",
    nomComplet(e.surveillant_nom, e.surveillant_prenom), nomComplet(e.surveillant2_nom, e.surveillant2_prenom),
    nomComplet(e.candidat_nom, e.candidat_prenom), statutPassage(e, maintenant),
    duree(hm(e.heure_fin) - debutSurveillance(e)),
  ]);
  // Totaux par surveillant (le surveillant choisi, sinon tous ceux des créneaux affichés)
  const surveillants = new Map<number, string>();
  for (const e of eps) {
    if (e.surveillant_id) surveillants.set(e.surveillant_id, nomComplet(e.surveillant_nom, e.surveillant_prenom));
    if (e.surveillant2_id) surveillants.set(e.surveillant2_id, nomComplet(e.surveillant2_nom, e.surveillant2_prenom));
  }
  const ids = [...surveillants.keys()]
    .filter((id) => survId == null || id === survId)
    .sort((a, b) => (surveillants.get(a) ?? "").localeCompare(surveillants.get(b) ?? "", "fr"));
  for (const id of ids) {
    const passes = eps.filter((e) => (e.surveillant_id === id || e.surveillant2_id === id)
      && statutPassage(e, maintenant) === "Passé");
    lignes.push([
      "TOTAL", "", "", "", "", surveillants.get(id), "", "",
      `${passes.length} candidat(s) passé(s)`, passes.length ? duree(minutesCumulees(passes)) : "0h00",
    ]);
  }
  return {
    entetes: ["Date", "Horaire", "Matière", "Salle", "Salle de préparation", "1er surveillant", "2e surveillant",
      "Candidat", "Passage", "Durée surveillée"],
    lignes,
  };
}

export function AffectationSurveillants({ planningId, surveillants }: { planningId: number; surveillants: SurveillantLite[] }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [epreuves, setEpreuves] = useState<EpreuveFlat[] | null>(null);
  const [survId, setSurvId] = useFiltre<number | "">("surv-affectation:surveillant", "", planningId);
  const [fDateDu, setFDateDu] = useFiltre("surv-affectation:dateDu", "", planningId);
  const [fDateAu, setFDateAu] = useFiltre("surv-affectation:dateAu", "", planningId);
  const [fMatiere, setFMatiere] = useFiltre("surv-affectation:matiere", "", planningId);
  const [fHeure, setFHeure] = useFiltre("surv-affectation:heure", "", planningId);
  const [fSalle, setFSalle] = useFiltre("surv-affectation:salle", "", planningId);
  // "" = tous, "sans" = sans 1er surveillant, "avec" = avec un 1er surveillant, "lui" = où il est affecté
  const [fEtat, setFEtat] = useFiltre<"" | "sans" | "avec" | "lui">("surv-affectation:etat", "", planningId);
  // "" = tous, "avec" / "sans" candidat assigné
  const [fCandidat, setFCandidat] = useFiltre<"" | "avec" | "sans">("surv-affectation:candidat", "", planningId);
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [enCours, setEnCours] = useState(false);

  const charger = useCallback(async () => {
    try {
      const data = await get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`);
      setEpreuves(data.filter((e) => e.statut !== "ANNULEE"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      setEpreuves([]);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planningId]);
  useEffect(() => { setEpreuves(null); setSelection(new Set()); charger(); }, [charger]);

  const candidatsSurv = useMemo(
    () => surveillants.filter((s) => s.actif && s.actif_planning !== false)
      .sort((a, b) => `${a.nom} ${a.prenom}`.localeCompare(`${b.nom} ${b.prenom}`, "fr")),
    [surveillants],
  );
  const surv = candidatsSurv.find((s) => s.id === survId) ?? null;

  if (epreuves === null) return <div className="p-8 text-center"><Spinner /></div>;
  if (epreuves.length === 0) return <Empty message="Aucun créneau dans ce planning" />;

  const dates = [...new Set(epreuves.map((e) => e.date))].sort();
  const matieres = [...new Set(epreuves.map((e) => e.matiere))].sort((a, b) => a.localeCompare(b, "fr"));
  const salles = [...new Set(epreuves.map((e) => e.salle_intitule).filter((s): s is string => !!s))]
    .sort((a, b) => a.localeCompare(b, "fr", { numeric: true }));
  const dansDates = (e: EpreuveFlat) => (!fDateDu || e.date >= fDateDu) && (!fDateAu || e.date <= fDateAu);
  const heures = [...new Set(epreuves.filter(dansDates).map((e) => e.heure_debut.slice(0, 5)))].sort();

  // Ses créneaux actuels, et ceux qui le mettraient dans deux salles à la fois
  const siens = surv ? epreuves.filter((e) => e.surveillant_id === surv.id || e.surveillant2_id === surv.id) : [];
  const conflitDe = (e: EpreuveFlat): EpreuveFlat | undefined => {
    if (!surv || e.surveillant_id === surv.id || e.surveillant2_id === surv.id) return undefined;
    return siens.find((a) => a.date === e.date && a.salle_id !== e.salle_id
      && hm(a.heure_debut) < hm(e.heure_fin) && hm(e.heure_debut) < hm(a.heure_fin));
  };

  const visibles = epreuves
    .filter((e) => dansDates(e))
    .filter((e) => !fMatiere || e.matiere === fMatiere)
    .filter((e) => !fHeure || e.heure_debut.slice(0, 5) === fHeure)
    .filter((e) => !fSalle || (fSalle === "__sans" ? !e.salle_intitule : e.salle_intitule === fSalle))
    .filter((e) => !fCandidat || (fCandidat === "avec" ? e.candidat_id != null : e.candidat_id == null))
    .filter((e) => {
      if (fEtat === "sans") return e.surveillant_id == null;
      if (fEtat === "avec") return e.surveillant_id != null;
      if (fEtat === "lui") return !!surv && (e.surveillant_id === surv.id || e.surveillant2_id === surv.id);
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.heure_debut.localeCompare(b.heure_debut)
      || (a.salle_intitule ?? "").localeCompare(b.salle_intitule ?? "", "fr", { numeric: true }));

  const cochees = visibles.filter((e) => selection.has(e.id));
  const toutCoche = visibles.length > 0 && cochees.length === visibles.length;
  const filtresActifs = !!(fDateDu || fDateAu || fMatiere || fHeure || fSalle || fEtat || fCandidat);

  const basculer = (id: number) => setSelection((prev) => {
    const s = new Set(prev);
    if (s.has(id)) s.delete(id); else s.add(id);
    return s;
  });

  async function affecter(champ: "surveillant_id" | "surveillant2_id") {
    if (!surv || cochees.length === 0) return;
    const autre = champ === "surveillant_id" ? "surveillant2_id" : "surveillant_id";
    // Déjà à l'autre poste sur le même créneau : ignoré (il ne peut pas tenir les deux)
    const ignores = cochees.filter((e) => e[autre] === surv.id);
    const cibles = cochees.filter((e) => e[autre] !== surv.id && e[champ] !== surv.id);
    if (cibles.length === 0) {
      toast.error(ignores.length ? "Ce surveillant occupe déjà l'autre poste sur ces créneaux." : "Déjà affecté sur ces créneaux.");
      return;
    }
    const remplaces = cibles.filter((e) => e[champ] != null);
    const conflits = cibles.filter((e) => conflitDe(e));
    const role = champ === "surveillant_id" ? "1er surveillant" : "2ᵉ surveillant";
    const avertissements = [
      remplaces.length && `${remplaces.length} créneau(x) ont déjà un ${role} : il sera remplacé.`,
      conflits.length && `${conflits.length} créneau(x) chevauchent un autre de ses créneaux dans une autre salle.`,
      ignores.length && `${ignores.length} créneau(x) ignoré(s) : il y occupe déjà l'autre poste.`,
    ].filter(Boolean);
    if (avertissements.length && !await confirm(
      `Affecter ${surv.prenom} ${surv.nom} comme ${role} sur ${cibles.length} créneau(x) ?\n\n${avertissements.join("\n")}`,
      { confirmLabel: "Affecter", danger: conflits.length > 0 },
    )) return;
    setEnCours(true);
    try {
      await post(`plannings/${planningId}/epreuves/affecter-groupe`, { epreuve_ids: cibles.map((e) => e.id), [champ]: surv.id });
      toast.success(`${surv.prenom} ${surv.nom} affecté(e) comme ${role} sur ${cibles.length} créneau(x)`);
      setSelection(new Set());
      await charger();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally { setEnCours(false); }
  }

  async function retirer() {
    if (!surv) return;
    const en1 = cochees.filter((e) => e.surveillant_id === surv.id).map((e) => e.id);
    const en2 = cochees.filter((e) => e.surveillant2_id === surv.id).map((e) => e.id);
    if (en1.length + en2.length === 0) { toast.error("Ce surveillant n'est affecté sur aucun des créneaux cochés."); return; }
    if (!await confirm(`Retirer ${surv.prenom} ${surv.nom} de ${en1.length + en2.length} créneau(x) ?`, { confirmLabel: "Retirer", danger: true })) return;
    setEnCours(true);
    try {
      if (en1.length) await post(`plannings/${planningId}/epreuves/affecter-groupe`, { epreuve_ids: en1, surveillant_id: null });
      if (en2.length) await post(`plannings/${planningId}/epreuves/affecter-groupe`, { epreuve_ids: en2, surveillant2_id: null });
      toast.success(`Retiré(e) de ${en1.length + en2.length} créneau(x)`);
      setSelection(new Set());
      await charger();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally { setEnCours(false); }
  }

  const nbPremier = siens.filter((e) => e.surveillant_id === surv?.id).length;
  const joursSiens = new Set(siens.map((e) => e.date)).size;
  const champ = "w-full";

  return (
    <div className="space-y-4">
      {/* Surveillant + résumé */}
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Surveillant">
          <Select
            value={survId}
            onChange={(e) => { setSurvId(e.target.value ? Number(e.target.value) : ""); setSelection(new Set()); }}
            className="min-w-[240px]"
          >
            <option value="">— Choisir un surveillant</option>
            {candidatsSurv.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nom} {s.prenom}{s.actif_planning == null ? " (non associé à ce planning)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        {surv && (
          <p className="text-sm text-gray-900 pb-2">
            <strong>{siens.length}</strong> créneau(x) affecté(s) — {nbPremier} en 1er, {siens.length - nbPremier} en 2ᵉ
            · {joursSiens} journée(s)
          </p>
        )}
      </div>

      {/* Filtres */}
      <div className="rounded-xl border border-black/10 bg-white shadow-sm p-4 space-y-3">
        <div className="grid gap-3 grid-cols-2 md:grid-cols-4 lg:grid-cols-7">
          <Field label="Du">
            <Select className={champ} value={fDateDu} onChange={(e) => {
              const v = e.target.value; setFDateDu(v); if (v && fDateAu && fDateAu < v) setFDateAu(v);
            }}>
              <option value="">Début</option>
              {dates.map((d) => <option key={d} value={d}>{jour(d)}</option>)}
            </Select>
          </Field>
          <Field label="Au">
            <Select className={champ} value={fDateAu} onChange={(e) => setFDateAu(e.target.value)}>
              <option value="">Fin</option>
              {dates.filter((d) => !fDateDu || d >= fDateDu).map((d) => <option key={d} value={d}>{jour(d)}</option>)}
            </Select>
          </Field>
          <Field label="Matière">
            <Select className={champ} value={fMatiere} onChange={(e) => setFMatiere(e.target.value)}>
              <option value="">Toutes</option>
              {matieres.map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
          <Field label="Heure de passage">
            <Select className={champ} value={heures.includes(fHeure) ? fHeure : ""} onChange={(e) => setFHeure(e.target.value)}>
              <option value="">Toutes</option>
              {heures.map((h) => <option key={h} value={h}>{h}</option>)}
            </Select>
          </Field>
          <Field label="Salle">
            <Select className={champ} value={fSalle} onChange={(e) => setFSalle(e.target.value)}>
              <option value="">Toutes</option>
              <option value="__sans">Sans salle</option>
              {salles.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Surveillance">
            <Select className={champ} value={fEtat} onChange={(e) => setFEtat(e.target.value as "" | "sans" | "avec" | "lui")}>
              <option value="">Tous les créneaux</option>
              <option value="sans">Sans 1er surveillant</option>
              <option value="avec">Avec 1er surveillant</option>
              <option value="lui" disabled={!surv}>Où il est affecté</option>
            </Select>
          </Field>
          <Field label="Candidat">
            <Select className={champ} value={fCandidat} onChange={(e) => setFCandidat(e.target.value as "" | "avec" | "sans")}>
              <option value="">Avec et sans candidat</option>
              <option value="avec">Avec candidat</option>
              <option value="sans">Sans candidat</option>
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-gray-900">
            <strong>{visibles.length}</strong> créneau(x){filtresActifs && <> sur {epreuves.length}</>}
            {cochees.length > 0 && <> · <strong>{cochees.length}</strong> coché(s)</>}
            {filtresActifs && (
              <button
                type="button"
                onClick={() => { setFDateDu(""); setFDateAu(""); setFMatiere(""); setFHeure(""); setFSalle(""); setFEtat(""); setFCandidat(""); }}
                className="ml-3 font-medium text-[#C62828] hover:underline"
              >
                Réinitialiser
              </button>
            )}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {enCours && <Loader2 className="h-4 w-4 animate-spin text-gray-800" />}
            <MenuExport
              disabled={visibles.length === 0}
              donnees={() => ({
                nom: `affectation_surveillants${surv ? `_${surv.nom}_${surv.prenom}`.replace(/\s+/g, "_") : ""}`,
                titre: surv ? `Affectation — ${surv.prenom} ${surv.nom.toUpperCase()}` : "Affectation des surveillants",
                sousTitre: [
                  fDateDu || fDateAu
                    ? `Du ${fDateDu ? jjmmaaaa(fDateDu) : "début"} au ${fDateAu ? jjmmaaaa(fDateAu) : "fin"}`
                    : "Toutes les journées",
                  fMatiere, fHeure && `passage à ${fHeure}`, fSalle && (fSalle === "__sans" ? "sans salle" : `salle ${fSalle}`),
                  fEtat === "sans" ? "sans 1er surveillant" : fEtat === "avec" ? "avec 1er surveillant" : fEtat === "lui" ? "ses créneaux" : "",
                  fCandidat === "avec" ? "avec candidat" : fCandidat === "sans" ? "sans candidat" : "",
                  `${visibles.length} créneau(x)`,
                ].filter(Boolean).join(" · "),
                ...lignesDecompte(visibles, surv?.id ?? null),
              })}
            />
            <Btn label={`Affecter en 1er (${cochees.length})`} icon={UserCheck} small
              disabled={!surv || cochees.length === 0 || enCours} onClick={() => affecter("surveillant_id")} />
            <Btn label={`Affecter en 2ᵉ (${cochees.length})`} icon={UserCheck} small variant="ghost"
              disabled={!surv || cochees.length === 0 || enCours} onClick={() => affecter("surveillant2_id")} />
            <Btn label="Retirer" icon={UserMinus} small variant="danger"
              disabled={!surv || cochees.length === 0 || enCours} onClick={retirer} />
          </div>
        </div>
        {!surv && (
          <p className="text-sm text-gray-900">Choisissez un surveillant pour l&apos;affecter aux créneaux cochés.</p>
        )}
      </div>

      {/* Créneaux */}
      {visibles.length === 0 ? (
        <Empty message="Aucun créneau ne correspond" sub="Modifiez les filtres." />
      ) : (
        <div className="rounded-xl border bg-white shadow-sm overflow-auto max-h-[calc(100vh-14rem)]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#F5F5F5] text-left text-xs text-gray-900">
                <th className="px-3 py-2.5 w-8">
                  <input type="checkbox" checked={toutCoche} aria-label="Tout cocher" className="accent-[#C62828] cursor-pointer"
                    onChange={() => setSelection(toutCoche ? new Set() : new Set(visibles.map((e) => e.id)))} />
                </th>
                {["Jour", "Horaire", "Matière", "Salle", "1er surveillant", "2ᵉ surveillant", "Candidat"].map((h) => (
                  <th key={h} className="px-3 py-2.5 font-semibold whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibles.map((e) => {
                const conflit = conflitDe(e);
                const lui1 = !!surv && e.surveillant_id === surv.id;
                const lui2 = !!surv && e.surveillant2_id === surv.id;
                return (
                  <tr key={e.id} onClick={() => basculer(e.id)}
                    className={`border-t border-black/5 cursor-pointer ${selection.has(e.id) ? "bg-red-50" : lui1 || lui2 ? "bg-emerald-50/60" : "hover:bg-black/[0.02]"}`}>
                    <td className="px-3 py-2" onClick={(ev) => ev.stopPropagation()}>
                      <input type="checkbox" checked={selection.has(e.id)} onChange={() => basculer(e.id)}
                        aria-label={`Cocher le créneau du ${e.date} à ${e.heure_debut.slice(0, 5)}`} className="accent-[#C62828] cursor-pointer" />
                    </td>
                    <td className="px-3 py-2 capitalize whitespace-nowrap text-gray-900">{jour(e.date)}</td>
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-gray-900">{e.heure_debut.slice(0, 5)}–{e.heure_fin.slice(0, 5)}</td>
                    <td className="px-3 py-2 text-gray-900">{e.matiere}</td>
                    <td className="px-3 py-2 text-gray-900">{e.salle_intitule ?? <span className="italic text-gray-700">Sans salle</span>}</td>
                    <td className={`px-3 py-2 ${lui1 ? "font-semibold text-emerald-800" : "text-gray-900"}`}>
                      {nomComplet(e.surveillant_nom, e.surveillant_prenom) || <span className="italic text-amber-800">À affecter</span>}
                    </td>
                    <td className={`px-3 py-2 ${lui2 ? "font-semibold text-emerald-800" : "text-gray-900"}`}>
                      {nomComplet(e.surveillant2_nom, e.surveillant2_prenom) || <span className="text-gray-700">—</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-900">
                      {nomComplet(e.candidat_nom, e.candidat_prenom) || <span className="text-gray-700">—</span>}
                      {conflit && (
                        <span className="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-red-700"
                          title={`Déjà affecté(e) le même jour de ${conflit.heure_debut.slice(0, 5)} à ${conflit.heure_fin.slice(0, 5)} en salle ${conflit.salle_intitule ?? "?"}`}>
                          <AlertTriangle className="h-3 w-3" /> Chevauchement
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

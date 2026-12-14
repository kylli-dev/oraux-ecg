"use client";

import { API_ESPACE } from "../../_espace/api";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { RED, PageLoader } from "../_ui";
import { ServeurIndisponible, lireMe, AccueilTitre, Section } from "../../_espace/ui";

const API = API_ESPACE;

type ExaminateurMe = {
  id: number;
  nom: string;
  prenom: string;
  email: string;
  matieres: string[];
  a_un_mot_de_passe?: boolean;
};

// Champs utiles au résumé (le détail est sur la page planning)
type EpreuveResume = {
  id: number;
  date: string;
  matiere: string;
  heure_debut: string;
  candidat_id: number | null;
  candidat_nom: string | null;
  candidat_prenom: string | null;
  salle_intitule: string | null;
  note_statut: string | null;
  statut?: string | null;
};

// Lignes montrées à l'accueil pour la prochaine journée ; le reste est dans « Mon planning »
const LIGNES_MAX = 8;

function authHeaders() {
  const token = sessionStorage.getItem("examinateur_token") ?? "";
  return { Authorization: `Bearer ${token}` };
}

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long",
  });
}

// Accueil : ce qui attend l'examinateur (notes, prochaine journée), sans grille de
// raccourcis — les pages sont dans la barre du haut.
export default function ExaminateurAccueilPage() {
  const router = useRouter();
  const [me, setMe] = useState<ExaminateurMe | null>(null);
  const [epreuves, setEpreuves] = useState<EpreuveResume[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Serveur injoignable ou saturé (ex. 429) : message au lieu d'une page blanche
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem("examinateur_token");
    if (!token) { router.replace("/examinateur"); return; }

    lireMe(`${API}/examinateur/me`, token)
      .then(({ status, data }) => {
        if (status === 401) { sessionStorage.removeItem("examinateur_token"); router.replace("/examinateur"); return; }
        if (data) setMe(data);
        else setErreur(true);
      })
      .finally(() => setLoading(false));

    // Résumé (notes à saisir, prochaine journée) — chargé indépendamment :
    // en cas d'échec, ces sections ne s'affichent simplement pas.
    fetch(`${API}/examinateur/me/epreuves`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (Array.isArray(data)) setEpreuves(data); })
      .catch(() => {});
  }, [router]);

  if (loading) return <PageLoader />;
  if (erreur) return <ServeurIndisponible />;
  if (!me) return null;

  // Date du jour en heure locale (toISOString passe en UTC et décale la date la nuit)
  const n = new Date();
  const today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  const prochaine = epreuves ? [...new Set(epreuves.map((e) => e.date))].sort().find((d) => d >= today) : undefined;
  // Notes en attente : épreuves commencées, avec un candidat présent, sans note validée
  const commencee = (e: EpreuveResume) => new Date(`${e.date}T${(e.heure_debut ?? "00:00").slice(0, 5)}:00`) <= n;
  const aNoter = (epreuves ?? []).filter((e) => e.candidat_id && e.statut !== "ABSENT" && commencee(e));
  const nbASaisir = aNoter.filter((e) => !e.note_statut).length;
  const nbProvisoires = aNoter.filter((e) => e.note_statut === "BROUILLON").length;

  const duJour = (epreuves ?? [])
    .filter((e) => e.date === prochaine)
    .sort((a, b) => a.heure_debut.localeCompare(b.heure_debut));
  const avecCandidat = duJour.filter((e) => e.candidat_id);
  const libres = duJour.length - avecCandidat.length;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <AccueilTitre
        prenom={me.prenom}
        detail={[me.matieres.length > 0 && `Examinateur · ${me.matieres.join(", ")}`, me.email].filter(Boolean).join(" · ")}
      />

      {(nbASaisir > 0 || nbProvisoires > 0) && (
        <Section titre="Notes en attente">
          <p className="text-sm text-gray-900">
            {nbASaisir > 0 && <><strong>{nbASaisir}</strong> note{nbASaisir > 1 ? "s" : ""} à saisir</>}
            {nbASaisir > 0 && nbProvisoires > 0 && " et "}
            {nbProvisoires > 0 && <><strong>{nbProvisoires}</strong> note{nbProvisoires > 1 ? "s" : ""} provisoire{nbProvisoires > 1 ? "s" : ""} à valider</>}.
          </p>
          <Link
            href="/examinateur/notes"
            className="mt-3 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition"
            style={{ backgroundColor: RED }}
          >
            Saisir mes notes
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Section>
      )}

      {epreuves && (
        <Section
          titre={prochaine ? (prochaine === today ? "Aujourd'hui" : "Prochaine journée") : "Prochaine journée"}
          action={prochaine && (
            <Link href="/examinateur/planning" className="inline-flex items-center gap-1.5 text-sm font-semibold hover:underline underline-offset-4" style={{ color: RED }}>
              Mon planning <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          )}
        >
          {!prochaine ? (
            <p className="text-sm text-gray-900">Aucune journée d&apos;oral prévue pour l&apos;instant.</p>
          ) : (
            <>
              <p className="text-lg font-semibold text-gray-900 first-letter:uppercase">
                {formatDate(prochaine)}
                <span className="ml-2 text-sm font-medium text-gray-800">
                  {avecCandidat.length} candidat{avecCandidat.length > 1 ? "s" : ""}
                  {libres > 0 && `, ${libres} créneau${libres > 1 ? "x" : ""} libre${libres > 1 ? "s" : ""}`}
                </span>
              </p>
              {avecCandidat.length > 0 && (
                <ol className="mt-3 divide-y divide-black/10 border-y border-black/10">
                  {avecCandidat.slice(0, LIGNES_MAX).map((e) => (
                    <li key={e.id} className="grid grid-cols-[3.5rem_1fr_auto] items-baseline gap-x-4 py-2.5 text-sm">
                      <span className="tabular-nums font-semibold text-gray-900">{e.heure_debut.slice(0, 5)}</span>
                      <span className="min-w-0 truncate font-medium text-gray-900">
                        {`${e.candidat_prenom ?? ""} ${e.candidat_nom ?? ""}`.trim()}
                        {e.statut === "ABSENT" && <span className="ml-2 text-xs font-semibold text-amber-800">absent</span>}
                      </span>
                      <span className="text-gray-800 whitespace-nowrap">
                        {me.matieres.length > 1 && `${e.matiere} · `}
                        {e.salle_intitule ? `salle ${e.salle_intitule}` : "salle à venir"}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {avecCandidat.length > LIGNES_MAX && (
                <p className="mt-2 text-sm text-gray-800">
                  et {avecCandidat.length - LIGNES_MAX} autre{avecCandidat.length - LIGNES_MAX > 1 ? "s" : ""} dans{" "}
                  <Link href="/examinateur/planning" className="font-semibold underline underline-offset-4 text-gray-900">Mon planning</Link>
                </p>
              )}
            </>
          )}
        </Section>
      )}
    </div>
  );
}

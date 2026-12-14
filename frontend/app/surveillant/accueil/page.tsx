"use client";

import { API_ESPACE } from "../../_espace/api";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { RED, PageLoader } from "../_ui";
import { ContactsUtiles } from "../_contacts";
import { ServeurIndisponible, lireMe, AccueilTitre, Section } from "../../_espace/ui";

const API = API_ESPACE;

// Champs utiles au résumé (le détail est sur la page planning)
type EpreuveResume = {
  date: string;
  heure_debut: string;
  heure_fin: string;
  preparation_minutes: number | null;
  candidat_prenom: string | null;
  candidat_nom: string | null;
  salle_intitule: string | null;
  candidat_id: number | null;
  statut: string;
};

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long",
  });
}

// Accueil : le prochain passage et les contacts, sans grille de raccourcis — les pages sont
// dans la barre du haut.
export default function SurveillantAccueilPage() {
  const router = useRouter();
  const [me, setMe] = useState<{ nom: string; prenom: string; email: string } | null>(null);
  const [epreuves, setEpreuves] = useState<EpreuveResume[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Serveur injoignable ou saturé (ex. 429) : message au lieu d'une page blanche
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem("surveillant_token");
    if (!token) { router.replace("/surveillant"); return; }
    lireMe(`${API}/surveillant/me`, token)
      .then(({ status, data }) => {
        if (status === 401) { sessionStorage.removeItem("surveillant_token"); router.replace("/surveillant"); return; }
        if (data) setMe(data);
        else setErreur(true);
      })
      .finally(() => setLoading(false));

    // Résumé (créneaux, candidats, prochaine journée) — chargé indépendamment :
    // en cas d'échec, la section ne s'affiche simplement pas.
    fetch(`${API}/surveillant/me/epreuves`, { headers: { Authorization: `Bearer ${token}` } })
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
  const minutes = n.getHours() * 60 + n.getMinutes();
  const enMin = (h: string) => { const [hh, mm] = h.split(":").map(Number); return hh * 60 + (mm || 0); };
  // Jour J : prochain candidat (ou celui en cours)
  const duJour = (epreuves ?? []).filter((e) => e.date === today && e.candidat_id);
  const suivant = duJour
    .filter((e) => enMin(e.heure_fin) > minutes)
    .sort((a, b) => a.heure_debut.localeCompare(b.heure_debut))[0];

  // Prochain passage : créneaux avec un candidat (les créneaux vides ne demandent rien
  // au surveillant) pas encore terminés à l'heure qu'il est
  const prochaine = epreuves
    ?.filter((e) => e.candidat_id && (e.date > today || (e.date === today && enMin(e.heure_fin) > minutes)))
    .map((e) => e.date)
    .sort()[0];
  const nbProchaine = prochaine ? (epreuves ?? []).filter((e) => e.date === prochaine && e.candidat_id).length : 0;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <AccueilTitre prenom={me.prenom} detail={`Surveillance des oraux · ${me.email}`} />

      {duJour.length > 0 ? (
        <Section titre="Aujourd'hui">
          <p className="text-sm text-gray-900">
            <strong>{duJour.length}</strong> candidat{duJour.length > 1 ? "s" : ""} à surveiller.
          </p>
          <p className="mt-1 text-base font-semibold text-gray-900">
            {suivant
              ? `${enMin(suivant.heure_debut) <= minutes ? "En cours" : "Prochain"} : ${`${suivant.candidat_prenom ?? ""} ${suivant.candidat_nom ?? ""}`.trim()} à ${suivant.heure_debut}${suivant.salle_intitule ? `, salle ${suivant.salle_intitule}` : ""}`
              : "Tous les passages de la journée sont terminés."}
          </p>
          <Link
            href="/surveillant/aujourdhui"
            className="mt-4 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition"
            style={{ backgroundColor: RED }}
          >
            Pointer les présences
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Section>
      ) : epreuves && (
        <Section titre="Prochain passage">
          {prochaine ? (
            <>
              <p className="text-lg font-semibold text-gray-900 first-letter:uppercase">
                {formatDate(prochaine)}
                <span className="ml-2 text-sm font-medium text-gray-800">
                  {nbProchaine} candidat{nbProchaine > 1 ? "s" : ""}
                </span>
              </p>
              <Link href="/surveillant/planning" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold hover:underline underline-offset-4" style={{ color: RED }}>
                Voir la liste <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </>
          ) : (
            <p className="text-sm text-gray-900">Aucun passage prévu pour l&apos;instant.</p>
          )}
        </Section>
      )}

      <ContactsUtiles className="mt-8" />
    </div>
  );
}

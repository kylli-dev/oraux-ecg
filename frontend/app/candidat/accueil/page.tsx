"use client";

import { API_ESPACE } from "../../_espace/api";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { RED, PageLoader } from "../_ui";
import { ServeurIndisponible, lireMe, AccueilTitre, Section } from "../../_espace/ui";
import { nettoyerHtml } from "../../_espace/nettoyerHtml";

const API_BASE = API_ESPACE;

interface CandidatMe {
  id: number;
  nom: string;
  prenom: string;
  email: string;
  profil: string | null;
  login: string | null;
  planning_clos?: boolean;
}

// Inscription active (GET /portal/me/inscription) : seuls les champs affichés ici
interface InscriptionResume {
  date: string;
  epreuves?: {
    id: number;
    matiere: string;
    heure_debut: string;
    heure_fin?: string;
    heure_prepa: string | null;
    salle_intitule: string | null;
    salle_preparation_intitule: string | null;
  }[];
}

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
}

// « Aujourd'hui » / « Demain » pour une date au format AAAA-MM-JJ (heure locale), sinon null
function jourRelatif(d: string): string | null {
  const ajout = (n: number) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toLocaleDateString("sv-SE"); };
  return d === ajout(0) ? "aujourd'hui" : d === ajout(1) ? "demain" : null;
}

// « Préparation en salle 1004, puis oral à 09:00 en salle 1003 »
function phraseEpreuve(e: NonNullable<InscriptionResume["epreuves"]>[number]): string {
  const oral = `oral à ${e.heure_debut}${e.salle_intitule ? ` en salle ${e.salle_intitule}` : ""}`;
  if (!e.heure_prepa) return oral.charAt(0).toUpperCase() + oral.slice(1);
  return `Préparation${e.salle_preparation_intitule ? ` en salle ${e.salle_preparation_intitule}` : ""}, puis ${oral}`;
}

// Accueil : le contenu d'abord (vos oraux), pas de grille de raccourcis — les pages sont
// déjà dans la barre du haut.
export default function AccueilCandidatPage() {
  const router = useRouter();
  const [me, setMe] = useState<CandidatMe | null>(null);
  const [consignes, setConsignes] = useState<string | null>(null);
  // undefined = pas encore chargée (ou en erreur : la section ne s'affiche pas), null = aucune
  const [inscription, setInscription] = useState<InscriptionResume | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem("candidat_token");
    if (!token) {
      router.replace("/candidat");
      return;
    }
    lireMe(`${API_BASE}/portal/me`, token)
      .then(({ status, data }) => {
        // Session expirée : retour à la connexion ; serveur saturé ou injoignable : message
        if (status === 401 || status === 403 || status === 404) {
          sessionStorage.removeItem("candidat_token");
          router.replace("/candidat");
          return;
        }
        if (data) setMe(data);
        else setErreur(true);
      })
      .finally(() => setLoading(false));

    // Encadré "Consignes" — éditable côté admin (Paramétrages > Messages-type, code
    // CONSIGNES_ACCUEIL). Chargé indépendamment : si ça échoue, il ne s'affiche simplement pas.
    fetch(`${API_BASE}/portal/consignes-accueil`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      // HTML saisi dans l'admin : nettoyé avant d'être injecté (balises de mise en forme seules)
      .then((data) => setConsignes(nettoyerHtml(data?.corps_html ?? "").trim() || null))
      .catch(() => {});

    // Inscription, chargée elle aussi indépendamment
    fetch(`${API_BASE}/portal/me/inscription`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : undefined))
      .then((data) => setInscription(data))
      .catch(() => {});
  }, [router]);

  if (loading) return <PageLoader />;
  if (erreur) return <ServeurIndisponible />;
  if (!me) return null;

  // Planning fermé : plus d'inscription ni de liste d'attente
  const clos = !!me.planning_clos;
  const epreuves = inscription?.epreuves ?? [];

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <AccueilTitre
        prenom={me.prenom}
        detail={[me.profil && `Filière ${me.profil}`, me.email].filter(Boolean).join(" · ")}
      />

      {inscription !== undefined && (
        <Section titre="Vos oraux">
          {inscription ? (
            <>
              <p className="text-lg font-semibold text-gray-900 first-letter:uppercase">
                {formatDate(inscription.date)}
                {jourRelatif(inscription.date) && (
                  <span className="ml-2 text-base font-medium" style={{ color: RED }}>{jourRelatif(inscription.date)}</span>
                )}
              </p>
              {epreuves.length > 0 && (
                <ol className="mt-3 divide-y divide-black/10 border-y border-black/10">
                  {epreuves.map((e) => (
                    <li key={e.id} className="grid grid-cols-[4.5rem_1fr] sm:grid-cols-[4.5rem_8rem_1fr] gap-x-4 gap-y-0.5 py-3 text-sm">
                      <span className="tabular-nums text-base font-semibold text-gray-900">{e.heure_prepa ?? e.heure_debut}</span>
                      <span className="text-base font-semibold text-gray-900">{e.matiere}</span>
                      <span className="col-start-2 sm:col-start-3 text-gray-800">{phraseEpreuve(e)}</span>
                    </li>
                  ))}
                </ol>
              )}
              <Link href="/candidat/planning" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold hover:underline underline-offset-4" style={{ color: RED }}>
                {clos ? "Voir le détail" : "Gérer mon inscription"}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </>
          ) : clos ? (
            <p className="text-sm text-gray-900">Les inscriptions sont closes : vous n&apos;êtes inscrit à aucun créneau.</p>
          ) : (
            <>
              <p className="text-sm text-gray-900">Vous n&apos;avez pas encore choisi votre triplet de créneaux.</p>
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
                <Link
                  href="/candidat/planning"
                  className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white hover:opacity-90 transition"
                  style={{ backgroundColor: RED }}
                >
                  Choisir un créneau
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
                <Link href="/candidat/liste-attente" className="text-sm font-medium text-gray-900 underline underline-offset-4 hover:text-black">
                  Aucun créneau ne vous convient ? Liste d&apos;attente
                </Link>
              </div>
            </>
          )}
        </Section>
      )}

      {consignes && (
        <Section titre="Consignes">
          <div
            className="text-sm text-gray-900 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:space-y-1 [&_a]:underline [&_p+p]:mt-2"
            dangerouslySetInnerHTML={{ __html: consignes }}
          />
        </Section>
      )}
    </div>
  );
}

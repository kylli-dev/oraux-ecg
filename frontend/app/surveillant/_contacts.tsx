"use client";

// Encadré « Contacts utiles » (responsable des oraux, salle de coordination…) des pages
// Accueil et Aujourd'hui. Le contenu se modifie dans l'admin : Paramétrages >
// Messages-type > « Contacts utiles ». Affichage partagé avec l'espace candidat
// (app/_espace/contacts.tsx) : numéros et e-mails cliquables.

import { EncadreContacts, useContenuContacts } from "../_espace/contacts";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8002";

export function ContactsUtiles({ className = "" }: { className?: string }) {
  // Chargé indépendamment du reste de la page : en cas d'échec, l'encadré ne s'affiche pas
  const { html } = useContenuContacts(`${API}/surveillant/contacts`, "surveillant_token");
  if (!html) return null;
  return <EncadreContacts html={html} titre="Contacts utiles" className={className} />;
}

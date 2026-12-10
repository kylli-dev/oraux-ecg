"""
Prévenir le candidat et l'examinateur quand la salle ou l'horaire d'un créneau attribué
change à la dernière minute.

1. Un écouteur before_flush repère, quel que soit l'écran ou la route, toute épreuve avec
   un candidat dont la date, l'horaire, la préparation ou une salle change, et enregistre
   son état d'avant (ChangementANotifier).
2. Une boucle en tâche de fond (toutes les 30 s) traite la file quand plus rien n'a bougé
   depuis 2 minutes : une affectation de salles en masse (une requête par épreuve) donne
   ainsi UN email par personne, avec l'état final. Un aller-retour (B12 → C04 → B12) ne
   donne rien.
3. Dernière minute seulement : oral (avant ou après le changement) d'aujourd'hui à J+2. Les
   changements antérieurs figurent dans le rappel J-2 (services/rappels.py), qui reprend
   le tableau des créneaux à jour — inutile d'épuiser le quota d'emails.

Emails : Message-types CHANGEMENT_CANDIDAT et CHANGEMENT_EXAMINATEUR (Paramétrages).
Échecs d'envoi signalés dans la cloche admin. CHANGEMENTS_AUTO=0 : boucle désactivée.
"""
from __future__ import annotations

import json
import os
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from html import escape
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy import event, inspect
from sqlalchemy.orm import Session

_PARIS = ZoneInfo("Europe/Paris")
CHAMPS = ("demi_journee_id", "heure_debut", "heure_fin", "preparation_minutes", "salle_id", "salle_preparation_id")
DELAI_CALME = timedelta(minutes=2)
INTERVALLE_S = 30
JOURS_FENETRE = 2


def _maintenant_utc() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _valeur(v):
    return v.strftime("%H:%M") if hasattr(v, "strftime") else v


# ── 1. Détection ───────────────────────────────────────────────────────────────

def _noter_changements(session: Session, _contexte, _instances) -> None:
    from app.models.changement_a_notifier import ChangementANotifier
    from app.models.epreuve import Epreuve

    for e in list(session.dirty):
        if not isinstance(e, Epreuve) or e.id is None or e.candidat_id is None:
            continue
        etat = inspect(e)
        # Candidat changé en même temps : c'est une inscription, prévenue par ailleurs
        if etat.attrs.candidat_id.history.has_changes():
            continue
        historiques = {c: etat.attrs[c].history for c in CHAMPS}
        if not any(h.has_changes() for h in historiques.values()):
            continue
        avant = {
            c: _valeur(h.deleted[0] if h.deleted else getattr(e, c))
            for c, h in historiques.items()
        }
        session.add(ChangementANotifier(epreuve_id=e.id, avant=json.dumps(avant), cree_le=_maintenant_utc()))


def installer_suivi_changements() -> None:
    if not event.contains(Session, "before_flush", _noter_changements):
        event.listen(Session, "before_flush", _noter_changements)


# ── 2. Traitement de la file ───────────────────────────────────────────────────

def _hm_moins(hm: str | None, minutes: int | None) -> str | None:
    if not hm or not minutes:
        return None
    h, m = map(int, hm.split(":"))
    t = (h * 60 + m - minutes) % 1440
    return f"{t // 60:02d}:{t % 60:02d}"


def _differences(db: Session, avant: dict, e) -> tuple[list[str], date | None, date]:
    """Lignes « quoi : avant → après » du créneau, date d'avant, date d'après."""
    from app.models.demi_journee import DemiJournee
    from app.models.salle import Salle
    from app.services.email import date_fr

    def jour(dj_id):
        dj = db.get(DemiJournee, dj_id) if dj_id else None
        return dj.date if dj else None

    def salle(sid):
        s = db.get(Salle, sid) if sid else None
        return s.intitule if s else "non attribuée"

    apres = {c: _valeur(getattr(e, c)) for c in CHAMPS}
    d_avant, d_apres = jour(avant.get("demi_journee_id")), jour(apres["demi_journee_id"])
    lignes = []
    if d_avant != d_apres and d_avant and d_apres:
        lignes.append(f"date : {date_fr(d_avant)} → <strong>{date_fr(d_apres)}</strong>")
    h_av = f"{avant.get('heure_debut')} – {avant.get('heure_fin')}"
    h_ap = f"{apres['heure_debut']} – {apres['heure_fin']}"
    if h_av != h_ap:
        lignes.append(f"horaire de l'épreuve : {h_av} → <strong>{h_ap}</strong>")
    p_av = _hm_moins(avant.get("heure_debut"), avant.get("preparation_minutes"))
    p_ap = _hm_moins(apres["heure_debut"], apres["preparation_minutes"])
    if p_av != p_ap and (p_av or p_ap):
        lignes.append(f"début de la préparation : {p_av or 'aucune'} → <strong>{p_ap or 'aucune'}</strong>")
    for champ, libelle in (("salle_id", "salle d'examen"), ("salle_preparation_id", "salle de préparation")):
        if avant.get(champ) != apres[champ]:
            lignes.append(f"{libelle} : {escape(salle(avant.get(champ)))} → <strong>{escape(salle(apres[champ]))}</strong>")
    return lignes, d_avant, d_apres


def traiter_changements(db: Session, maintenant: datetime | None = None) -> tuple[int, int]:
    """Traite la file si elle est calme depuis DELAI_CALME. Retourne (envois, échecs)."""
    from app.models.candidat import Candidat
    from app.models.changement_a_notifier import ChangementANotifier
    from app.models.demi_journee import DemiJournee
    from app.models.epreuve import Epreuve
    from app.models.examinateur import Examinateur
    from app.services.email import (
        SITE_URL, build_from_template, date_fr, email_configure, send_email, tableau_epreuves,
    )

    maintenant = maintenant or datetime.now(tz=_PARIS)
    lignes_file = db.query(ChangementANotifier).order_by(ChangementANotifier.id).all()
    if not lignes_file:
        return 0, 0
    if max(l.cree_le for l in lignes_file) > _maintenant_utc() - DELAI_CALME:
        return 0, 0  # modifications en cours : on attend la fin
    avant_de: dict[int, dict] = {}
    for l in lignes_file:  # la plus ancienne ligne = état de départ
        avant_de.setdefault(l.epreuve_id, json.loads(l.avant))
    # Prise en charge de la file : un seul processus la traite
    ids = [l.id for l in lignes_file]
    pris = db.query(ChangementANotifier).filter(ChangementANotifier.id.in_(ids)).delete(synchronize_session=False)
    if pris != len(ids):
        db.rollback()
        return 0, 0
    db.commit()
    if not email_configure():
        return 0, 0

    aujourdhui = maintenant.date()
    limite = aujourdhui + timedelta(days=JOURS_FENETRE)
    par_candidat: dict[int, list] = defaultdict(list)
    par_examinateur: dict[int, list] = defaultdict(list)
    for epreuve_id, avant in avant_de.items():
        e = db.get(Epreuve, epreuve_id)
        if e is None or e.candidat_id is None:
            continue
        lignes, d_avant, d_apres = _differences(db, avant, e)
        if not lignes:
            continue
        dates = [d for d in (d_avant, d_apres) if d]
        if not any(aujourdhui <= d <= limite for d in dates):
            continue  # pas de dernière minute : le rappel J-2 donnera l'état à jour
        if d_apres == aujourdhui and e.heure_fin.strftime("%H:%M") <= maintenant.strftime("%H:%M"):
            continue  # créneau déjà terminé : simple correction
        par_candidat[e.candidat_id].append((e, lignes, d_apres))
        for ex_id in {e.examinateur_id, e.examinateur2_id} - {None}:
            par_examinateur[ex_id].append((e, lignes, d_apres))

    def liste(items, avec_candidat: bool) -> str:
        lis = []
        for e, lignes, d in sorted(items, key=lambda x: (x[2], x[0].heure_debut)):
            qui = ""
            if avec_candidat:
                c = db.get(Candidat, e.candidat_id)
                qui = f" — candidat(e) {escape(c.prenom)} {escape(c.nom)}" if c else ""
            lis.append(
                f"<li><strong>{escape(e.matiere)}</strong>, {date_fr(d)}{qui} :<br>" + "<br>".join(lignes) + "</li>"
            )
        return "<ul>" + "".join(lis) + "</ul>"

    envois: list[tuple] = []
    for cid, items in par_candidat.items():
        c = db.get(Candidat, cid)
        if not c or not c.email:
            continue
        jour_oral = min(d for _, _, d in items)
        triplet = (
            db.query(Epreuve).join(DemiJournee, DemiJournee.id == Epreuve.demi_journee_id)
            .filter(Epreuve.candidat_id == cid, DemiJournee.date == jour_oral).all()
        )
        message = build_from_template(db, "CHANGEMENT_CANDIDAT", {
            "prenom": c.prenom, "nom": c.nom, "date": date_fr(jour_oral),
            "changements": liste(items, False), "epreuves": tableau_epreuves(jour_oral, triplet),
            "url": f"{SITE_URL.rstrip('/')}/candidat",
        })
        if message:
            envois.append((f"{c.prenom} {c.nom}", c.email, message))
    for ex_id, items in par_examinateur.items():
        ex = db.get(Examinateur, ex_id)
        if not ex or not ex.email:
            continue
        message = build_from_template(db, "CHANGEMENT_EXAMINATEUR", {
            "prenom": ex.prenom, "nom": ex.nom, "changements": liste(items, True),
            "url": f"{SITE_URL.rstrip('/')}/examinateur",
        })
        if message:
            envois.append((f"{ex.prenom} {ex.nom} (examinateur·rice)", ex.email, message))

    ok, echecs = 0, []
    for qui, adresse, (sujet, corps) in envois:
        try:
            reussi = send_email(adresse, sujet, corps)
        except Exception as exc:  # noqa: BLE001
            print(f"[changements] envoi impossible à {adresse} : {exc}", flush=True)
            reussi = False
        if reussi:
            ok += 1
        else:
            echecs.append(f"{qui} ({adresse})")
    if echecs:
        from app.services.notifications import notifier_admins
        notifier_admins(
            db, BackgroundTasks(), "CHANGEMENT",
            f"{len(echecs)} avis de changement non envoyé(s)",
            "Salle ou horaire modifié, mais l'email n'a pas pu partir pour : "
            + " ; ".join(echecs[:20]) + (" ; …" if len(echecs) > 20 else ""),
            envoyer_email=False,
        )
        db.commit()
    if ok or echecs:
        print(f"[changements] {ok} email(s) envoyé(s), {len(echecs)} échec(s)", flush=True)
    return ok, len(echecs)


def _boucle() -> None:
    from app.db.session import SessionLocal

    time.sleep(60)  # laisse l'initialisation de la base se terminer
    while True:
        db = SessionLocal()
        try:
            traiter_changements(db)
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            print(f"[changements] traitement impossible : {exc}", flush=True)
        finally:
            db.close()
        time.sleep(INTERVALLE_S)


def demarrer_boucle_changements() -> None:
    if os.getenv("CHANGEMENTS_AUTO", "1") == "0":
        print("[changements] boucle désactivée (CHANGEMENTS_AUTO=0)", flush=True)
        return
    threading.Thread(target=_boucle, name="changements", daemon=True).start()

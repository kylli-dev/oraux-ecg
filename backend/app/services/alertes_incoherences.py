"""
Incohérences d'affectation signalées dans la cloche admin (type INCOHERENCE).

Mêmes règles que l'encadré de Salles & surveillants (frontend, salles.tsx) :
- un examinateur sur deux épreuves dont les horaires se recouvrent (même salle ou non) ;
- une salle d'examen occupée par deux épreuves qui se recouvrent ;
- un surveillant sur deux épreuves qui se recouvrent (alerte seulement : l'affectation
  reste permise, un surveillant d'étage peut couvrir plusieurs salles).
Seules les épreuves à venir (non annulées) comptent. Comme les conflits d'établissement,
la cloche appelle signaler_nouvelles_incoherences à chaque actualisation ; le calcul n'est
refait qu'une fois toutes les VERIFICATION_SECONDES (mémoire du processus), pour ne pas
relire toutes les épreuves à chaque fois (bande passante Supabase).
"""
from __future__ import annotations

import hashlib
import time as horloge
from collections import defaultdict
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.examinateur import Examinateur
from app.models.incoherence_signalee import IncoherenceSignalee
from app.models.planning import Planning
from app.models.salle import Salle
from app.models.surveillant import Surveillant
from app.services.notifications import notifier_admins

TYPE = "INCOHERENCE"
# Examinateur sur deux épreuves en même temps : notification à part, dont le clic ouvre
# Examinateurs > Affectation aux épreuves (les autres ouvrent Salles & surveillants)
TYPE_EXAMINATEUR = "INCOHERENCE_EXAMINATEUR"
VERIFICATION_SECONDES = 600
_PARIS = ZoneInfo("Europe/Paris")
_derniere_verification = 0.0


def _hm(t) -> str:
    return t.strftime("%H:%M")


def _date_fr(d: date) -> str:
    return d.strftime("%d/%m/%Y")


def _groupes_simultanes(rows, ressources):
    """{(jour, ressource) : épreuves} regroupées quand leurs horaires se recouvrent
    (A recouvre B, B recouvre C → un seul groupe). Retourne [(ressource_id, [rows])]."""
    par_cle = defaultdict(dict)
    for r in rows:
        for rid in ressources(r):
            if rid is not None:
                par_cle[(r.jour, rid)][r.id] = r
    res = []
    for (_, rid), eps in par_cle.items():
        courant, fin = [], None
        for r in sorted(eps.values(), key=lambda x: x.heure_debut):
            if courant and r.heure_debut < fin:
                courant.append(r)
                fin = max(fin, r.heure_fin)
            else:
                if len(courant) > 1:
                    res.append((rid, courant))
                courant, fin = [r], r.heure_fin
        if len(courant) > 1:
            res.append((rid, courant))
    return res


def detecter_incoherences(db: Session, aujourdhui: date) -> list[dict]:
    """Incohérences des épreuves à venir : [{cle, planning_id, jour, heure, texte}]."""
    rows = (
        db.query(
            Epreuve.id, Epreuve.matiere, Epreuve.heure_debut, Epreuve.heure_fin,
            Epreuve.salle_id, Epreuve.examinateur_id, Epreuve.examinateur2_id,
            Epreuve.surveillant_id, Epreuve.surveillant2_id,
            DemiJournee.date.label("jour"), DemiJournee.planning_id,
        )
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(DemiJournee.date >= aujourdhui, Epreuve.statut != "ANNULEE")
        .all()
    )
    examinateurs = _groupes_simultanes(rows, lambda r: {r.examinateur_id, r.examinateur2_id})
    salles = _groupes_simultanes(rows, lambda r: {r.salle_id})
    surveillants = _groupes_simultanes(rows, lambda r: {r.surveillant_id, r.surveillant2_id})
    if not (examinateurs or salles or surveillants):
        return []

    # Noms des seules ressources en cause
    def noms(modele, ids, libelle):
        if not ids:
            return {}
        return {x.id: libelle(x) for x in db.query(modele).filter(modele.id.in_(ids)).all()}

    ids_salles = {r.salle_id for _, eps in examinateurs + salles + surveillants for r in eps if r.salle_id}
    nom_salle = noms(Salle, ids_salles, lambda s: s.intitule)
    ids_ex = {i for _, eps in examinateurs + salles for r in eps for i in (r.examinateur_id, r.examinateur2_id) if i}
    nom_ex = noms(Examinateur, ids_ex, lambda e: f"{e.nom} {e.prenom}")
    nom_surv = noms(Surveillant, {rid for rid, _ in surveillants}, lambda s: f"{s.nom} {s.prenom}")

    def epreuve(r, avec: str) -> str:
        if avec == "salle":
            detail = nom_salle.get(r.salle_id, "sans salle") if r.salle_id else "sans salle"
        else:
            detail = " et ".join(nom_ex.get(i, "?") for i in (r.examinateur_id, r.examinateur2_id) if i) or "sans examinateur"
        return f"{r.matiere} {_hm(r.heure_debut)}–{_hm(r.heure_fin)} ({detail})"

    def entree(type_, rid, eps, texte):
        ids = ",".join(str(i) for i in sorted(r.id for r in eps))
        cle = f"{type_}:{rid}:" + hashlib.sha1(ids.encode()).hexdigest()[:40]
        return {"cle": cle, "ids": ids, "type": type_, "planning_id": eps[0].planning_id, "jour": eps[0].jour,
                "heure": min(r.heure_debut for r in eps), "texte": texte}

    res, deja = [], set()
    for rid, eps in examinateurs:
        salle_commune = eps[0].salle_id if all(r.salle_id and r.salle_id == eps[0].salle_id for r in eps) else None
        e = entree("examinateur", rid, eps, (
            f"Examinateur {nom_ex.get(rid, '?')} sur {len(eps)} épreuves en même temps"
            + (f", dans la même salle {nom_salle.get(salle_commune, '?')}" if salle_commune else "")
            + f", le {_date_fr(eps[0].jour)} : " + " ; ".join(epreuve(r, "salle") for r in eps)
        ))
        if salle_commune:
            deja.add(e["ids"])
        res.append(e)
    for rid, eps in salles:
        e = entree("salle", rid, eps, (
            f"Salle {nom_salle.get(rid, '?')} occupée par {len(eps)} épreuves en même temps, le "
            f"{_date_fr(eps[0].jour)} : " + " ; ".join(epreuve(r, "examinateur") for r in eps)
        ))
        if e["ids"] not in deja:  # même examinateur, même salle : déjà signalé
            res.append(e)
    for rid, eps in surveillants:
        res.append(entree("surveillant", rid, eps, (
            f"Surveillant {nom_surv.get(rid, '?')} sur {len(eps)} épreuves qui se chevauchent, le "
            f"{_date_fr(eps[0].jour)} : " + " ; ".join(epreuve(r, "salle") for r in eps)
        )))
    res.sort(key=lambda x: (x["jour"], x["heure"]))
    return res


def signaler_nouvelles_incoherences(db: Session, background_tasks: BackgroundTasks, force: bool = False) -> int:
    """Notifie les incohérences pas encore signalées ; oublie celles qui ont disparu.
    Retourne le nombre de nouvelles incohérences signalées. Fait son propre commit."""
    global _derniere_verification
    if not force and horloge.monotonic() - _derniere_verification < VERIFICATION_SECONDES:
        return 0
    _derniere_verification = horloge.monotonic()

    aujourdhui = datetime.now(tz=_PARIS).date()
    actuelles = {i["cle"]: i for i in detecter_incoherences(db, aujourdhui)}
    deja = {s.cle: s for s in db.query(IncoherenceSignalee).all()}
    for cle, s in deja.items():
        if cle not in actuelles:
            db.delete(s)

    nouvelles = [i for cle, i in actuelles.items() if cle not in deja]
    if nouvelles:
        maintenant = datetime.now(timezone.utc).replace(tzinfo=None)
        for i in nouvelles:
            db.add(IncoherenceSignalee(cle=i["cle"], signale_le=maintenant))
        # Une notification par planning et par écran de correction : examinateurs d'un côté
        # (Examinateurs > Affectation aux épreuves), salles et surveillants de l'autre
        # (Salles & surveillants)
        par_planning = defaultdict(list)
        for i in nouvelles:
            type_notif = TYPE_EXAMINATEUR if i["type"] == "examinateur" else TYPE
            par_planning[(i["planning_id"], type_notif)].append(i)
        noms_plannings = {
            p.id: p.nom
            for p in db.query(Planning).filter(Planning.id.in_([pid for pid, _ in par_planning])).all()
        }
        for (planning_id, type_notif), liste in par_planning.items():
            nom = noms_plannings.get(planning_id, "")
            quoi = "d'examinateur" if type_notif == TYPE_EXAMINATEUR else "d'affectation"
            if len(liste) == 1:
                titre = f"Incohérence {quoi} — {nom}"
                message = liste[0]["texte"] + "."
            else:
                titre = f"{len(liste)} incohérences {quoi} — {nom}"
                message = " ; ".join(i["texte"] for i in liste) + "."
            if len(message) > 1000:
                message = message[:990].rsplit(" ; ", 1)[0] + " ; …"
            notifier_admins(
                db, background_tasks, type_notif, titre=titre, message=message,
                planning_id=planning_id, envoyer_email=False,
            )

    try:
        db.commit()
    except IntegrityError:
        # Deux actualisations simultanées ont signalé la même incohérence
        db.rollback()
        background_tasks.tasks.clear()
        return 0
    return len(nouvelles)

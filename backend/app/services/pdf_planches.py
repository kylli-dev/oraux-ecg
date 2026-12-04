"""
Lecture du PDF d'une planche, avec copie sur le disque du serveur.

Les PDF sont stockés en base (colonne BYTEA) et sortent de PostgreSQL à deux fois leur
taille (encodage hexadécimal) : relus à chaque aperçu, cartouche et ZIP, ils épuisaient la
bande passante de Supabase. Chaque PDF n'est donc lu en base qu'une fois par démarrage du
serveur ; la base reste la référence (le disque de Render est vidé à chaque redémarrage).

Le contenu d'une planche ne change jamais après l'import (un nouveau fichier = une nouvelle
planche) : la copie ne peut pas être périmée. Les droits sont vérifiés par les routes.
"""
from __future__ import annotations

import hashlib
import os
import tempfile
from pathlib import Path
from typing import Optional

from sqlalchemy.orm import Session

from app.models.planche import Planche

# Un dossier par base : deux bases sur le même poste ont des planches de même id
_DOSSIER = Path(tempfile.gettempdir()) / (
    "oraux-planches-" + hashlib.sha256(os.getenv("DATABASE_URL", "").encode()).hexdigest()[:12]
)


def _chemin(p: Planche) -> Path:
    return _DOSSIER / f"{p.id}-{p.created_at:%Y%m%d%H%M%S%f}.pdf"


def lire_pdf(db: Session, p: Planche) -> Optional[bytes]:
    """Octets du PDF de la planche, ou None s'il n'est pas stocké."""
    chemin = _chemin(p)
    try:
        return chemin.read_bytes()
    except OSError:
        pass
    # Colonne seule : le PDF n'est pas gardé en mémoire par l'objet Planche
    data = db.query(Planche.fichier_data).filter(Planche.id == p.id).scalar()
    if not data:
        return None
    data = bytes(data)
    tmp = None
    try:
        _DOSSIER.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Écriture puis renommage : une lecture simultanée ne voit jamais un fichier partiel
        fd, tmp = tempfile.mkstemp(dir=_DOSSIER, suffix=".tmp")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, chemin)
    except OSError as e:  # disque plein, fichier ouvert… : on sert quand même le PDF
        print(f"[planches] copie disque impossible : {e}", flush=True)
        if tmp:
            Path(tmp).unlink(missing_ok=True)
    return data


def oublier_pdf(p: Planche) -> None:
    """À appeler quand la planche est supprimée."""
    try:
        _chemin(p).unlink(missing_ok=True)
    except OSError:
        pass

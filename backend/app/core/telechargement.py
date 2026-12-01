"""
En-tête Content-Disposition sûr pour les téléchargements.

Starlette encode les en-têtes HTTP en latin-1 : un nom de fichier contenant ’, œ, —, ou
des accents « décomposés » (noms de fichiers venus d'un Mac) levait UnicodeEncodeError
→ 500 « Internal Server Error » au téléchargement (ex. /planches/{id}/download).

On envoie donc (RFC 6266 / 5987) :
- filename="…"         : repli ASCII pour les vieux navigateurs ;
- filename*=UTF-8''…   : le vrai nom, encodé, utilisé par les navigateurs actuels.
"""
import re
import unicodedata
from urllib.parse import quote


def content_disposition(nom_fichier: str, inline: bool = False) -> str:
    nom = unicodedata.normalize("NFC", nom_fichier or "fichier")
    repli = unicodedata.normalize("NFKD", nom).encode("ascii", "ignore").decode("ascii")
    repli = re.sub(r'[^A-Za-z0-9._ -]+', "_", repli).strip() or "fichier"
    mode = "inline" if inline else "attachment"
    return f"{mode}; filename=\"{repli}\"; filename*=UTF-8''{quote(nom, safe='')}"

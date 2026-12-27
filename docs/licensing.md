# Licensing

## The 3D models

The KiCad libraries are published under **CC-BY-SA 4.0 with an exception** that
lets designs using the libraries stay under their own license (see `LICENSE.md`
of the upstream repository). This project redistributes the STEP files
unmodified, which implies:

- Keep the upstream `LICENSE.md`: `sync-models` copies it to `public/models/LICENSE.md`
  and the web page links to it.
- Credit the KiCad Libraries and link to the license (done in the page footer and
  in the MCP server instructions).
- Do not present the service as endorsed by the KiCad project.
- If you ever **modify** a model, the modified file is shared under the same license.

## Our own models

`public/models/SCTG_Custom.3dshapes/` holds models that KiCad does not provide.
They are drawn by SCTG Development from the manufacturers' dimensions, not copied
from the manufacturers' files. One was drawn starting from a generic example of the
TraceParts catalogue: `Molex_22-05-7088_KK-254_1x08_P2.54mm_Horizontal`. They are shared under the same terms as the KiCad
libraries (CC-BY-SA 4.0 with the design exception), so that one rule covers every
file of the service. Do not credit them to KiCad. Product names identify the parts
only; they belong to their owners.

The pictures of `public/previews/` are drawn from the models and follow the same license. The server says the author of each
model in `origin.author`, so that a user credits the right one.

## The search index

The catalog and the embeddings are derived from model names and footprint
descriptions. Footprint libraries carry the same upstream license, so keep the
attribution when publishing the catalog.

## This repository's code

No license is chosen yet: add one (for example MIT or Apache-2.0) before
publishing. The STEP files of `public/models/` are committed with it and keep their own license, described above.

This page is an engineering summary, not legal advice; read the upstream license text.

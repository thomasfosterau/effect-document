#!/bin/sh
# Makes the encrypted-*.pdf fixtures with qpdf: one page with a title, under
# each revision of the standard security handler. Run in this directory.
set -eu
plain=$(mktemp)
trap 'rm -f "$plain"' EXIT
cat > "$plain" <<'PDF'
%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length 45 >>
stream
BT /F1 12 Tf 20 150 Td (Read in full) Tj ET
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
6 0 obj
<< /Title (Kept from view) >>
endobj
trailer
<< /Root 1 0 R /Info 6 0 R /Size 7 >>
PDF
make() {
  name=$1 user=$2 owner=$3 bits=$4
  shift 4
  # qpdf warns about the missing cross-reference table, which it rebuilds
  qpdf --allow-weak-crypto --static-id --static-aes-iv --warning-exit-0 --no-warn \
    "--object-streams=$objects" --encrypt "$user" "$owner" "$bits" "$@" -- "$plain" "encrypted-$name.pdf"
}
objects=disable
make r2 user owner 40
make r3 user owner 128 --use-aes=n
make r4 user owner 128 --use-aes=y --cleartext-metadata
# no password to open it, only one to print or change it
make r4-open '' owner 128 --use-aes=y --print=none
objects=generate
make r5 user owner 256 --force-R5
make r6 'pässwört' owner 256

#!/bin/sh
# Turns an attachment into plain text for Dovecot's search index (fts_decoder), so searching finds words inside
# PDFs and office documents. Dovecot sends the attachment on stdin and its content type as $1. With no argument it
# asks which types are supported, and the second word of each line is the file extension it maps
# application/octet-stream attachments by. Output is UTF-8 text; anything that fails just gives no text.
formats='application/pdf pdf
application/x-pdf pdf
application/msword doc
application/vnd.ms-word doc
application/vnd.ms-excel xls
application/ms-excel xls
application/x-msexcel xls
application/vnd.ms-powerpoint ppt
application/mspowerpoint ppt
application/vnd.openxmlformats-officedocument.wordprocessingml.document docx
application/vnd.openxmlformats-officedocument.spreadsheetml.sheet xlsx
application/vnd.openxmlformats-officedocument.presentationml.presentation pptx
application/vnd.oasis.opendocument.text odt
application/vnd.oasis.opendocument.spreadsheet ods
application/vnd.oasis.opendocument.presentation odp
application/rtf rtf
text/rtf rtf
'

if [ -z "$1" ]; then
  # The list ends with an empty line.
  printf '%s' "$formats"
  echo
  exit 0
fi
fmt=$(echo "$formats" | awk -v t="$1" 'tolower($1) == tolower(t) { print $2; exit }')
[ -n "$fmt" ] || { echo "Content-Type $1 is not decoded" >&2; exit 1; }

tmp=$(mktemp) || exit 1
trap 'rm -f "$tmp"' EXIT INT TERM
# At most 20 MB of attachment, and 60 seconds per file: a broken or hostile file can't tie up indexing.
head -c 20971520 > "$tmp"
LANG=C.UTF-8
export LANG
run() { timeout 60 "$@" 2>/dev/null; }
# The XML inside zipped office files, with the tags turned into spaces.
xml_in_zip() { run unzip -p "$tmp" "$@" | sed -e 's/<[^>]*>/ /g' -e 's/&lt;/</g; s/&gt;/>/g; s/&quot;/"/g; s/&apos;/'"'"'/g; s/&amp;/\&/g'; }

case "$fmt" in
  pdf) run pdftotext -q -enc UTF-8 "$tmp" - ;;
  doc) run catdoc -d utf-8 "$tmp" ;;
  xls) run xls2csv -d utf-8 "$tmp" ;;
  ppt) run catppt -d utf-8 "$tmp" ;;
  rtf) run catdoc -d utf-8 "$tmp" ;;
  docx) xml_in_zip 'word/document.xml' 'word/header*.xml' 'word/footer*.xml' 'word/footnotes.xml' ;;
  xlsx) xml_in_zip 'xl/sharedStrings.xml' ;;
  pptx) xml_in_zip 'ppt/slides/slide*.xml' ;;
  odt | ods | odp) xml_in_zip 'content.xml' ;;
esac
exit 0

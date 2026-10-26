# Document Vault (historical import)

The Vault scans a folder you choose. It only reads files and never changes or moves them.

## Pasting a folder path

- You can paste a path copied with Explorer's **Copy as path**. The app removes the quotes and any extra spaces.
- If the path does not exist, or points to a file instead of a folder, you see a message in English or Marathi. The scan does not start.

## Scan limits

- The scan reads at most 10,000 files and goes at most 20 folders deep.
- Hidden entries, symbolic links and junctions are skipped, so a folder loop cannot repeat forever.
- Files larger than 20 MB are skipped.
- An entry that cannot be read is skipped and counted, and the scan goes on. This covers a permission-denied folder, a locked file and a OneDrive placeholder that is not downloaded. The count is written to the log.
- PDF text is extracted in a single linear pass, so an unusual PDF cannot freeze the window.
- When the 10,000-file limit is reached, the Vault says so in English or Marathi. Scan smaller folders (for example one year at a time) to include the rest.
- **Stop** ends the scan before the next file. Files already scanned are kept.

## How files are read

1. Plain text and simple uncompressed PDFs are read in the window.
2. Other PDFs, including the PDFs TEKNIC OS itself makes, are read by lopdf (MIT, see `THIRD_PARTY.md`). This handles compressed (Flate) streams, fully offline.
3. Only images and PDFs with no text layer go to OCR (Windows built-in OCR).

Steps 2 and 3 run in a separate copy of the app (a worker process) with a 120-second limit. The Windows PDF renderer and OCR are native code that can crash the process calling them on some files, and that cannot be caught. In the worker, a crash or hang fails only that file. It is counted as failed or unreadable, and the scan goes on.

## Logs

The app writes its log, including any panic, to `teknic-os.log` in its log folder:

- Windows: `%LOCALAPPDATA%\com.teknic.os\logs\`
- macOS: `~/Library/Logs/com.teknic.os/`

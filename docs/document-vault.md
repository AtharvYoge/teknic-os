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

## Logs

The app writes its log, including any panic, to `teknic-os.log` in its log folder:

- Windows: `%LOCALAPPDATA%\com.teknic.os\logs\`
- macOS: `~/Library/Logs/com.teknic.os/`

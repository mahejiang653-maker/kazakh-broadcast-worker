"""Independent offline transcript audit of CLI evaluation WAVs (no inference API).

Vosk can misrecognize region-specific words. Scores flag audio for listening;
they do not judge pronunciation, age, or speaker identity.
"""

import argparse
import hashlib
import json
import re
import subprocess
import unicodedata
from importlib.metadata import version
from pathlib import Path


def words(text):
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFC", text).lower())


def alignment(expected, heard):
    # Keep a deterministic edit breakdown: (total, substitutions, deletions, insertions).
    row = [(i, 0, 0, i) for i in range(len(heard) + 1)]
    for i, token in enumerate(expected, 1):
        new = [(i, 0, i, 0)]
        for j, actual in enumerate(heard, 1):
            if token == actual:
                new.append(row[j - 1])
                continue
            score, sub, delete, insert = row[j - 1]
            replace = (score + 1, sub + 1, delete, insert)
            score, sub, delete, insert = row[j]
            drop = (score + 1, sub, delete + 1, insert)
            score, sub, delete, insert = new[j - 1]
            add = (score + 1, sub, delete, insert + 1)
            new.append(min((replace, drop, add), key=lambda entry: entry[0]))
        row = new
    total, sub, delete, insert = row[-1]
    return dict(referenceWords=len(expected), recognizedWords=len(heard), substitutions=sub,
                deletions=delete, insertions=insert, wordErrorRate=total / len(expected) if expected else None)


def recognize(model, audio, text):
    from vosk import KaldiRecognizer

    data = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(audio), "-ac", "1", "-ar", "16000",
                           "-f", "s16le", "pipe:1"], check=True, capture_output=True).stdout
    recognizer = KaldiRecognizer(model, 16000)
    recognizer.SetWords(True)
    batches = []
    for offset in range(0, len(data), 8000):
        if recognizer.AcceptWaveform(data[offset:offset + 8000]):
            batches.append(json.loads(recognizer.Result()))
    batches.append(json.loads(recognizer.FinalResult()))
    transcript = " ".join(batch.get("text", "") for batch in batches).strip()
    return dict(file=audio.name, sha256=hashlib.sha256(audio.read_bytes()).hexdigest(),
                seconds=len(data) / 32000, transcript=transcript,
                words=[entry for batch in batches for entry in batch.get("result", [])],
                **alignment(words(text), words(transcript)))


def audit_case(model, folder):
    case = json.loads((folder / "case.json").read_text(encoding="utf-8"))
    plan, segments = case["plan"], case.get("segmentState", case.get("segments", []))
    source = "".join(block["text"] for block in plan)
    if len(segments) != len(plan):
        raise ValueError("Case has no per-segment completion ledger. Regenerate with the current evaluator.")
    received = {row["index"]: row["file"] for row in case.get("segments", [])
                if row.get("status") in ("received", "success") and row.get("file")}
    results = []
    for index, (segment, block) in enumerate(zip(segments, plan)):
        if segment["status"] != "complete":
            continue
        audio_name = received.get(index, f"segment-{index:03}.wav")
        if Path(audio_name).name != audio_name:
            raise ValueError("Evaluation file must be beside case.json")
        results.append(dict(index=index, sourceStart=block["start"], sourceEnd=block["end"],
                            **recognize(model, folder / audio_name, block["text"])))
    whole = recognize(model, folder / "complete.wav", source) if case["status"] == "complete" else None
    return dict(model=case["model"]["id"], status=case["status"], sourceCharacters=len(source),
                completedSegments=len(results), plannedSegments=len(plan), segments=results, whole=whole)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--asr-model-dir", type=Path, required=True)
    parser.add_argument("--case", action="append", type=Path, default=[])
    parser.add_argument("--clip", action="append", nargs=2, type=Path, metavar=("WAV", "REFERENCE_TEXT"), default=[])
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if not args.case and not args.clip:
        parser.error("Provide at least one --case or --clip.")
    from vosk import Model, SetLogLevel

    SetLogLevel(-1)
    model = Model(str(args.asr_model_dir))
    report = dict(asr=args.asr_model_dir.name, voskVersion=version("vosk"),
                  normalization="NFC, lowercase, word/digit tokens; no ASR prompting or accent substitution",
                  caveat="Recognizer errors and regional spellings affect WER; review flagged audio by ear.",
                  cases={str(path): audit_case(model, path) for path in args.case},
                  clips=[recognize(model, wav, ref.read_text(encoding="utf-8")) for wav, ref in args.clip])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()

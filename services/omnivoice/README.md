# OmniVoice Kazakh lab backend

This is an adapter for an existing GPU machine, not a GPU provisioning script.
The original `/api/omnivoice` remains available for rollback. The experimental
gateway `/api/omnivoice-lab` requires `OMNIVOICE_KAZAKH_LAB_ENABLED=true`.
The production gateway `/api/omnivoice-kazakh` has separate shared, dedicated
and disabled modes. The production workflow selects the shared Space unless
an operator explicitly selects the legacy or dedicated mode.

## Reviewed identities

`config/omnivoice-kazakh.json` is shared by the UI, Worker and Python adapter.
It locks upstream source, inference weights, audio Tokenizer and public Space
revisions. `requirements.lock` pins the resolved Python dependencies, including
PyTorch/torchaudio 2.8.0+cu128 and Transformers 5.3.0. Its dependency resolution
has been checked; GPU execution of this dedicated image still needs a GPU host.

- Existing site checkpoint: `shyngys879/KazakhTTS-OmniVoice`, revision
  `a2de2fba9c80c3ff88d59b6c9c3f7f2b2b40377d`. Its public Demo was PAUSED at
  inspection. This is a finetune, not the generic k2-fsa checkpoint.
- AI4Kazakh's replacement for the retired Kazakh URL: `ai4kazakh/omnivoice-kk-ru-en`,
  revision `b3a6e722de92e02c2b57766a59b4988abe435dec`. This is a **different**
  trilingual checkpoint. Keep language set to Kazakh; do not mix earlier
  Kazakh-only samples with its evaluations.
- Generic extra control: `k2-fsa/OmniVoice`, revision
  `3fc979d1cd72492cd679c5ac2611e0d7ac047ba1`. Never report this as the site's
  existing checkpoint in an A/B result.

The finetune whitelist extension follows its model card and is scoped to the
Kazakh inference call under the GPU lock. The original whitelist is restored.
Snapshots are explicitly resolved at fixed revisions and only inference files
are downloaded (no optimizer, scheduler or training RNG files). A local bundle
points at the separately pinned audio Tokenizer, so the upstream loader cannot
silently download a newer Tokenizer. Text normalization is disabled to preserve
the user's Xinjiang Kazakh terminology and spelling.

## License and access gate

The model card specifies **CC BY-NC 4.0** and gated weight access:
<https://huggingface.co/ai4kazakh/omnivoice-kk-ru-en>.
Do not accept the Hugging Face conditions on another person's behalf. An account
that already has approved access must supply `HF_TOKEN` to the GPU host securely.
This token is never sent to the browser or to the Cloudflare lab response.

The dataset card <https://huggingface.co/datasets/NCSpeech/YO-CPT-kk> says its
annotations/compilation are CC BY 4.0, while source-recording rights remain with
their creators. A noncommercial model license does not clear all source rights.
The trilingual card also identifies [YO-CPT-ru](https://huggingface.co/datasets/NCSpeech/YO-CPT-ru)
(CC BY 4.0 compilation and annotations, source rights retained), English
distillation from [KazParC](https://huggingface.co/datasets/issai/kazparc)
(gated, no explicit license in the public metadata) and multi-speaker event
examples. This integration neither downloads nor redistributes those corpora.
Commercial deployment is not approved by this integration. Credit AI4Kazakh
and link [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/);
indicate stitching/level adjustments when publishing. The
[Space terms](https://huggingface.co/spaces/CCRss/omnivoice-kazakh/blob/main/README.md)
apply to shared output too.

Before loading Kazakh weights, the service requires both an operator-set
`OMNIVOICE_NONCOMMERCIAL_CONFIRMED=true` and a request marked
`usage=noncommercial-research`. Keep the operator flag unset until the actual
use case is confirmed. The separate lab UI also asks the tester to confirm
noncommercial research use. Reference mode requires an accurate transcript and
an own/authorized recording; locally generated synthetic anchors are explicitly
marked `source=synthetic` and do not impersonate a real person.

## Existing GPU deployment

Build from the repository root:

```sh
docker build -f services/omnivoice/Dockerfile -t qazaq-omnivoice-lab .
```

Run only on an already available, authorized GPU host with a suitable NVIDIA
driver/container runtime. Supply `HF_TOKEN`, `OMNIVOICE_SERVICE_TOKEN`, and the
license flag via the host's secret mechanism, not CLI literals or source files.
Mount `/data` for HF snapshots, reference prompts and segment cache. Run one
Uvicorn process (`--workers 1`) per GPU; the included command does this.
`OMNIVOICE_PRECISION=fp16` is the default, `bf16` checks hardware support, and
`fp32` is available for evaluation. CPU loading is rejected unless the operator
explicitly sets `OMNIVOICE_ALLOW_CPU_TEST=true`; no CPU weight load occurs by
default or during health checks.

Expose the service through the host's existing HTTPS ingress. Set Worker secrets
`OMNIVOICE_SERVICE_URL` and `OMNIVOICE_SERVICE_TOKEN` for the lab to test it.
Enable the production secrets only when preparing an authorized cutover as described below.
`GET /health` reports availability/configuration without loading models.
`POST /v1/synthesize` requires the service bearer token and validates the request
before model load. A busy GPU returns 429 instead of loading another model.

One model remains resident between segments. Switching models unloads the old
one before loading the new one. Reference prompts are keyed by model revision,
audio SHA-256 and exact transcript, cached in memory, and saved using the
upstream `VoiceClonePrompt.save/load` format. Only server-created prompt files
are loaded; user-supplied pickle/prompt files are never accepted. Generated
segment caching is keyed by the full condition, source text and effective seed.

The initial seed is user-controlled. Segment `i`, attempt `a` uses
`(seed + i*1009 + (a-1)*1000003) % 2**31`. This is reproducible retry variation,
not a speaker-identity guarantee. A paused request reuses its attempt identity.
The gateway and browser do not silently ignore a seed on public demos: public
seed input is disabled/rejected because those APIs do not expose it.

## Long text and audio

The browser stores each completed WAV and a condition fingerprint in IndexedDB.
Reloading the same job resumes its completed chunks. Changing the model,
revision, voice slots, reference/transcript, seed, speed or chunk strategy makes
a different job. It never silently truncates the 4,800–5,000-character script.
The restore button also reads the saved segment ledger without starting a GPU
request. A complete job can be assembled again while its service is offline.

Semantic planning uses full punctuation/paragraph boundaries, protects initials,
decimal/date periods and ordinal news labels, and keeps the exact source spans.
The v2 planner uses both words and characters to estimate duration; sizes
20/30/45 use distinct budgets. It balances blocks within a news paragraph
instead of leaving a short trailing sentence when a more even split fits.
These are estimates, not forced durations; a sentence is never cut to meet a budget.
Pre-upgrade jobs keep their original plan/fingerprint. Starting a v2 plan keeps
the original parts in local storage and uses a different fingerprint.
A unit over 1,600 characters requires manual semantic punctuation rather than a
word/name cut. Whole-request mode is explicitly labeled as internally chunked:
OmniVoice itself uses fixed first-chunk/reference conditioning for long inputs.

Voice-design jobs may use the first complete generated segment as the fixed
synthetic reference for the remaining pieces. That reference segment cannot be
replaced while reusing later pieces; a changed anchor needs a new job. Uploaded
reference mode reuses the identical audio and transcript across all chunks.
Each segment has at most two attempts. Failed/missing pieces prevent final
download; completed pieces remain stored. Local silence/clipping/duration checks
are guards, **not** ASR verification of omissions/repetitions or speaker identity.
An explicit single-segment retry submits only the selected piece. If a replacement
fails, the prior valid WAV is kept. Dedicated retries are keyed by task, segment
and attempt even without a seed; the same interrupted attempt can replay cached
audio, while attempt two actually invokes inference.

`GET /api/omnivoice-lab?model=kazakh` reports public Space readiness without
uploading data or invoking synthesis. Paused, startup error, changed revision,
unreachable metadata, refused queue submission, and dedicated GPU/weight
preflight conditions do not spend a segment's attempt if inference never started.
Opaque failures after dispatch still count. No model is automatically substituted.

WAV joining retains voiced samples. It adds only missing sentence/paragraph
silence, uses 2 ms boundary tapers, limits per-piece level adjustment to 1.5 dB,
and applies a final whole-file peak gain if needed. No pitch shift, neural
denoiser, reverb or heavy compression is added. Review seams by ear.

## Testing and evaluation

```sh
npm run test:omnivoice
npx tsc -p tsconfig.omnivoice.json --noEmit
node scripts/omnivoice-evaluate.mjs --model kazakh --noncommercial-research
```

The last command plans only. Add `--run` for actual shared-GPU inference; no
resources are rented. The fixture is a 4,882-character **fictional** news-style
script covering every requested local term. Examples:

```sh
node scripts/omnivoice-evaluate.mjs --run --model kazakh --mode design --strategy whole --noncommercial-research --out outputs/omni-whole
node scripts/omnivoice-evaluate.mjs --run --model kazakh --mode design --strategy semantic --seconds 20 --noncommercial-research --out outputs/omni-semantic20
```

Clone comparisons require `--reference FILE --transcript FILE` plus an explicit
`--reference-kind synthetic` or `--reference-kind authorized`. Use the same
reference bytes and accurate transcript for both models. Missing audio, resource
limits and public API errors remain failed rows, never synthetic benchmarks.
Rerun the same `--out` folder and settings to resume. Set `--planner-version 1`
only to reproduce the old plan. `--independent-design` disables the synthetic
anchor for a design control. `--steps` changes the inference budget. For the
dedicated comparison, set `OMNIVOICE_SERVICE_URL` and `OMNIVOICE_SERVICE_TOKEN`
through the existing environment, then use `--transport dedicated --seed 1398`.
The CLI does not provision infrastructure or accept a model's access conditions.

Optional independent ASR audit (offline, evaluation only): install `vosk==0.3.45`,
obtain `vosk-model-small-kz-0.42` from <https://alphacephei.com/vosk/models> and
ensure FFmpeg is available. Then run:

```sh
python scripts/omnivoice-audit-asr.py --asr-model-dir /path/to/vosk-model-small-kz-0.42 \
  --case outputs/omni-semantic20 --out outputs/omni-asr.json
```

The audit scores only saved complete segments and, if present, the complete WAV.
Recognition errors from Xinjiang spellings and limited ASR coverage require
listening review. WER is not a speaker, pronunciation or naturalness score.
Public Space version checking cannot attest the exact loaded weights, dependency
versions, GPU peak memory, or cost. Those fields remain unavailable until a
controlled backend provides measurements. The inspection/runtime report records
the actual successful and blocked cases separately.

## Production switch and rollback

The lab Worker and main CI publish with `OMNIVOICE_KAZAKH_STUDIO_ENABLED=shared`
by default. The separate lab route stays off in production. The Worker accepts
only the explicit mode selected at deployment; it never silently downgrades a
dedicated request to a public one. No mode loads a checkpoint on Workers.

- **shared**: the native form discloses the CCRss Space before submitting any
  text or audio. The Worker verifies the remote model declaration and both Space
  SHAs, not the weight bytes. The API only reports a Space revision. This version
  uses Gradio SSE v3, queue IDs 4/5 (tts/clone) and 3/1 (custom settings or
  synthetic anchors). Confirm the IDs and six slots in /config whenever the
  Space changes. ZeroGPU quota refusals become HTTP 429 `space-quota`, without
  spending a segment attempt. No user credentials, paid credits or GPU rentals
  are used. Ready means the Space is running, not that there is free quota.
  Before promoting a new version, exercise the isolated Worker with a fictional
  Kazakh sentence and verify non-silent 24 kHz mono audio. Do not claim an
  exact weight revision, fixed seeds or persistent prompt caching in this mode.
- **true**: dedicated only. Supply `OMNIVOICE_SERVICE_URL` and
  `OMNIVOICE_SERVICE_TOKEN` in both Worker and repository Actions secrets.
  An approved host must have access to the pinned weights and confirm
  noncommercial use. Main CI runs `node scripts/verify-omnivoice-cutover.mjs`
  before publishing, requiring fresh non-silent audio from the pinned revision.
  Missing service credentials never send data to a public service.
- **false**: set this repository Actions variable and redeploy to restore the
  old panel globally. Alternatively roll back the Worker version. Individual
  visitors can switch to the legacy panel and back without redeployment.
  The old public Space may be paused independently of this site.

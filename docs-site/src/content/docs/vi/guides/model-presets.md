---
title: Preset model
description: Lưu các bộ model ưa thích có tên theo từng task, như image, video hoặc speech, để multix tự chọn khi lệnh chạy không có --model, trên CLI, qua MCP và qua REST API.
---

Preset model là một bộ model ưa thích có tên, chia theo task (`image`,
`video`, `speech`, …). Khi bạn chạy một lệnh nhận `--model` mà không truyền
model, multix lấy model từ preset đang dùng. Bạn có thể giữ nhiều preset, ví
dụ `fast` cho bản nháp và `quality` cho bản cuối, và đặt một preset làm mặc
định.

Preset được lưu ở hai nơi riêng biệt:

- **CLI:** trong một file cục bộ, `~/.multix/presets.json` (xem
  [File và biến môi trường](#file-và-biến-môi-trường)).
- **MCP server và REST API:** lưu theo từng tài khoản trên server, đọc và sửa
  bằng tool `multix_presets` hoặc `/api/v1/model-presets`. Preset trên server
  và preset của CLI không được đồng bộ với nhau.

## Lần chạy dùng model nào

1. Model bạn truyền rõ ràng: `--model` trên CLI, `options.model` trong
   `multix_run` hoặc `POST /api/v1/jobs`. Model này luôn được ưu tiên.
2. Model của preset đang dùng cho lệnh đó (xem [Chọn preset](#chọn-preset)).
3. Model mặc định của lệnh từ biến môi trường, như `FAL_IMAGE_MODEL` hoặc
   `OPENAI_TTS_MODEL` (xem [Biến môi trường](/vi/reference/environment/#ghi-đè-model-và-endpoint)).
4. Model mặc định có sẵn của lệnh.

Preset chỉ điền `--model` khi có model phù hợp:

- **Lệnh của provider** (`fal image`, `gemini generate`, `openai generate-speech`, …)
  dùng model đầu tiên, cho task mà lần chạy thực hiện, có provider trùng với
  nhóm lệnh. Ví dụ `gemini generate` (task `image`) lấy model `gemini:` đầu
  tiên trong danh sách `image` của preset và bỏ qua các mục `fal:`.
- Lệnh phục vụ nhiều task sẽ xác định task từ đầu vào: có ảnh nguồn
  (`--image`, `--image-url`, `--first-frame`, …) thì `fal video` là lần chạy
  `image-to-video` và `toapis image` là `image-edit` (`toapis video` chỉ tính
  `--first-frame`: `--image` của nó là ảnh tham chiếu), ảnh hoặc video nguồn kèm
  `--audio` khiến `sume video` là lần chạy `lipsync`; không có thì là `video` và
  `image`. Lần chạy không xác định được task (`atlas audio` không có `--audio`:
  giọng nói hay nhạc?) sẽ không nhận model từ preset.
- **`multix generate <task>`** dùng model đầu tiên của task đó, hoặc model đầu
  tiên của `--provider` khi bạn truyền, và truyền nó dưới dạng
  `--model provider:model`. `generate video --image …` tìm trong
  `image-to-video`, còn `generate image --image …` tìm trong `image-edit`. Chỉ
  bản thân `generate` lấy preset: lệnh của provider mà nó chạy không tự chọn
  thêm model nào.
- **`multix speech generate`** dùng model `speech` đầu tiên (của `--provider`
  khi có) và đặt luôn `--provider` theo model đó khi bạn không truyền.
- Các lệnh chạy model bất kỳ, như `fal run` và `atlas run`, không bao giờ bị
  preset thay đổi.

Trên server, `multix_run` và `POST /api/v1/jobs` áp dụng preset cho lệnh của
provider và `speech generate` (server không chạy `multix generate`; hãy chạy
lệnh của provider mà nó sẽ chuyển tới).

Khi preset không có model cho lệnh, lệnh chạy như không có preset. Model của
preset được kiểm tra như model bạn tự gõ: trên server, nó vẫn phải qua giới hạn
model của server, spend guard và bước kiểm tra chi phí trước khi chạy.

## Chọn preset

| Nơi dùng | Mặc định | Chọn preset khác | Không dùng preset |
|---|---|---|---|
| CLI | preset mặc định trong file preset | `MULTIX_PRESET=<name> multix …` | `MULTIX_PRESET=none multix …` |
| MCP `multix_run` | preset mặc định của tài khoản | `"preset": "<name>"` | `"preset": "none"` |
| REST `POST /api/v1/jobs` | preset mặc định của tài khoản | `"preset": "<name>"` | `"preset": "none"` |

Tên preset không tồn tại là lỗi, không bao giờ âm thầm chuyển sang model khác.

[Workflow của skill](/vi/guides/mcp-server/#workflow-của-skill)
(`multix_workflow`) không dùng preset: một revision workflow đã được cấp quyền
chạy đúng các bước của nó.

## CLI

```bash
# Tạo preset (hoặc sửa preset đã có) và đặt làm mặc định.
# Lặp lại một task để thêm model dự phòng của provider khác.
multix presets set fast \
  --model image=fal:fal-ai/flux/schnell \
  --model image=gemini:gemini-3-pro-image \
  --model speech=openai:gpt-4o-mini-tts \
  --description "cheap drafts" --default

multix presets list                     # mọi preset, đánh dấu preset mặc định
multix presets show fast                # model theo từng task của một preset
multix presets set fast --clear speech  # xóa model của một task
multix presets default quality          # đổi preset mặc định
multix presets default --none           # không có preset mặc định
multix presets delete fast              # alias: rm

# Lệnh sẽ nhận model nào, mà không chạy lệnh
multix presets resolve gemini generate
multix presets resolve generate --task image
multix presets resolve speech generate --preset quality
```

`presets set` thay model của từng task bạn chỉ định bằng `--model` và giữ
nguyên các task khác. Mọi lệnh con đều nhận `--json`.

Khi preset cung cấp model, multix in
`Model <provider>:<model> from preset "<name>" (<task>)` ra stderr, và
[envelope kết quả](/vi/reference/for-ai-agents/) của `--json` có thêm trường
`preset`:

```json
{ "preset": { "name": "fast", "task": "image", "model": "fal:fal-ai/flux/schnell" } }
```

Model được chọn cũng được ghi vào lịch sử chạy, nên `multix rerun <id>` chạy
lại đúng model đó kể cả khi preset đã đổi.

### File và biến môi trường

| Biến | Mục đích |
|---|---|
| `MULTIX_PRESET` | Preset dùng cho lệnh này thay cho preset mặc định, hoặc `none`. |
| `MULTIX_PRESETS_FILE` | File preset dùng thay cho `~/.multix/presets.json`. |

`.env` của project được đặt `MULTIX_PRESET` (nó chỉ chọn một trong các preset
của chính bạn) nhưng không được đặt `MULTIX_PRESETS_FILE`; hãy đặt biến này
trong shell hoặc `~/.multix/.env`. Khi có `MULTIX_DISABLE_HOME_ENV` mà không có `MULTIX_PRESETS_FILE`,
preset bị tắt.

## MCP

Tool `multix_presets` quản lý preset của tài khoản trên server:

| `action` | Tham số |
|---|---|
| `list` | không có |
| `get` | `name` |
| `save` | `name`, `models` (khi có, thay toàn bộ bảng task của preset), `description`, `default` (`true` để đặt làm mặc định, `false` để thôi làm mặc định) |
| `delete` | `name` |
| `set_default` | `default_name`: tên một preset, hoặc `null` để không có preset mặc định |

```json
{
  "action": "save",
  "name": "fast",
  "models": { "image": ["fal:fal-ai/flux/schnell"], "speech": "openai:gpt-4o-mini-tts" },
  "default": true
}
```

Sau đó `multix_run` dùng preset khi không có `options.model`; truyền
`"preset": "quality"` hoặc `"preset": "none"` để chọn. Khi preset cung cấp
model, kết quả có trường `preset` giống envelope của CLI.

## REST API

Các route cần API key có [scope](/vi/guides/rest-api/#scope) `jobs` và dùng
cùng kho lưu với `multix_presets`.

| Method | Path | Mục đích |
|---|---|---|
| `GET` | `/api/v1/model-presets` | Mọi preset và preset mặc định (không có `default` khi chưa có preset mặc định). |
| `PATCH` | `/api/v1/model-presets` | Đặt hoặc bỏ preset mặc định: `{ "default": "<name>" }` hoặc `{ "default": null }`. |
| `GET` | `/api/v1/model-presets/{name}` | Một preset. |
| `PUT` | `/api/v1/model-presets/{name}` | Tạo (`201`) hoặc thay thế (`200`): `{ "models", "description"?, "default"? }`. Bỏ `description` thì mô tả bị xóa; bỏ `default` thì giữ nguyên trạng thái mặc định của preset. |
| `DELETE` | `/api/v1/model-presets/{name}` | Xóa preset; nếu đó là preset mặc định thì sau đó không còn preset mặc định. |

```bash
curl -s -X PUT https://multix.zuey.me/api/v1/model-presets/fast \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "models": { "image": ["fal:fal-ai/flux/schnell"] }, "default": true }'

curl -s -X POST https://multix.zuey.me/api/v1/jobs \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "command": "fal image", "args": ["a red fox"], "preset": "fast" }'
```

## Quy tắc và giới hạn

- **Tên:** 1–64 ký tự: chữ thường, chữ số, `_` và `-`, bắt đầu bằng chữ hoặc
  chữ số. `none` là tên dành riêng.
- **Model:** `<provider>:<model>`, trong đó provider là nhóm lệnh (`fal`,
  `gemini`, `openai`, `atlas`, …). ID model có thể chứa thêm dấu hai chấm;
  không có khoảng trắng, tối đa 256 ký tự.
- **Task:** `image`, `image-edit`, `video`, `image-to-video`, `video-edit`,
  `speech`, `transcription`, `music`, `sfx`, `voice`, `3d`, `analysis`,
  `document`, `avatar-video`, `lipsync`, `upscale`.
- Tối đa **50** preset, **8** model cho mỗi task và mô tả dài tối đa 200 ký tự.
- Preset chỉ chứa tên model, không bao giờ chứa key.

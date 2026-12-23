---
title: Dành cho AI agent
description: Cách ngắn gọn, ổn định để agent khám phá multix và tạo lệnh có thể lặp lại.
---

## Ưu tiên Markdown route

Mỗi route tài liệu có cùng path cộng thêm `.md`. Hãy dùng route này khi agent
cần context gọn, gần source hơn HTML đã render.

```text
https://multix.zuey.me/commands/gemini.md
https://multix.zuey.me/commands/minimax.md
https://multix.zuey.me/reference/environment.md
https://multix.zuey.me/llms.txt
```

## Giao thức cho agent

`multix guide` in giao thức này trên một màn hình, đúng với version đang cài.

1. **Khám phá.** `multix models --task <task> --ready` liệt kê các lệnh phục vụ
   một task, model mặc định, key đã đặt hay chưa và lệnh có chạy async không.
   Task: `image`, `image-edit`, `video`, `image-to-video`, `video-edit`,
   `speech`, `transcription`, `music`, `sfx`, `voice`, `3d`, `analysis`,
   `document`, `avatar-video`, `any`. Thêm `--provider <group>` để lọc,
   `--json` để nhận mảng JSON.
   Các runner chung (`fal run`, `replicate run`, OpenRouter, Atlas) chuyển
   thẳng mọi model id của provider và được đánh dấu `any_model` kèm
   `model_scope`; multix chưa xác minh các id đó. Model đã xác minh có input đã
   biết: `multix models --model <id>` hiển thị input, voice, định dạng đầu ra
   và một ví dụ (id không có trong danh sách trả về `verified: null`), và
   `fal run` cảnh báo khi `--input` không khớp với model. Speech qua fal: các
   model TTS của ElevenLabs và Gemini dùng `fal tts` (flag có kiểu, được kiểm
   tra trước khi gửi; id TTS khác của fal cần `--text-field`), còn MiniMax dùng
   một dòng `fal run` chỉ nêu model đã xác minh đó.
   `multix models --task <task> --live` liệt kê thêm những model mà catalog
   của fal, OpenRouter và Atlas Cloud đang phục vụ (và của WaveSpeedAI, khi có
   `WAVESPEED_API_KEY`), và khi có `GEMINI_API_KEY`, các model
   Gemini tạo media (ảnh, video, giọng nói, nhạc và âm thanh khác) mà danh sách
   Models API của key đó nêu. Gemini không báo modality đầu ra, nên một model
   chỉ được tính là media khi thuộc một họ model mà Google ghi rõ là tạo media;
   model chỉ trả về text và họ model chưa biết bị loại ra. Danh sách đó là những
   gì một key dùng được, được cache riêng theo từng key (không chia sẻ), nên nguồn
   của nó có `scope: "key"`; không có key thì nguồn Gemini là `unavailable` và
   các model Gemini đã xác minh giữ `listed: null`. Một id Gemini được phát hiện
   mà lệnh gemini nhận (ví dụ `gemini-2.5-flash-image` với `gemini generate`)
   ghi rõ `command` đó; các id khác ghi là chưa có lệnh multix nào chạy được.
   Khi có `META_API_KEY`, lệnh cũng đọc danh sách `GET /v1/models` theo key
   của Meta, được cache theo từng key theo cùng cách: các model Muse Image,
   Muse Video và Muse Voice Transcribe, và SAM trong task `analysis`, mỗi model
   kèm lệnh `multix meta` chạy nó, nên phiên bản Muse hoặc SAM mới xuất hiện mà
   không cần bản phát hành multix mới.
   Mỗi model được đánh dấu `verified` hay
   không, kèm `listed` (`true`/`false`, hoặc `null` khi không đọc được toàn bộ catalog)
   và trạng thái `missing` cho model đã xác minh mà catalog công khai không còn
   liệt kê (đã bị gỡ hoặc đổi tên), hoặc `not-listed-for-key` khi danh sách của
   key bỏ sót nó: key có thể không có quyền dùng (`lyria-4` cần key gói trả phí),
   nên model không bị coi là đã gỡ. Catalog được cache một ngày trong
   `~/.multix/cache/models` (`--refresh` để tải lại; `MULTIX_CACHE_DIR` và
   `MULTIX_MODELS_TTL` đổi thư mục và TTL tính bằng giây, tối đa 7 ngày). Khi offline, bản
   cache cũ (tối đa 7 ngày) được dùng; không có bản nào như vậy thì catalog là
   `unavailable` và không model nào được coi là có sẵn.
   Với model có niêm yết mà multix chưa xác minh,
   [`multix catalog schema`](/vi/commands/catalog/#khám-phá-model-provider-đang-niêm-yết)
   cho biết các trường input và multix có chạy được không, còn `catalog validate`
   kiểm tra input của bạn miễn phí.
   Với `image`, `video`, `lipsync`, `upscale` và `3d`, `--live` còn thêm
   `providers`: mọi provider mà [`multix generate`](/vi/commands/generate/)
   có thể route task tới, kèm model của nó (live khi provider có catalog, nếu
   không thì static), `ready` và `command` để chạy.
2. **Kiểm tra miễn phí.** Thêm `--dry-run` vào bất kỳ lệnh nào: các bước kiểm
   tra cục bộ vẫn chạy (flag, file đầu vào), rồi request đầu tiên tới
   provider được in ra (method, URL không có query string, body với giá trị dài
   đã rút gọn, chỉ tên header, trừ giá trị header `model` của Fish Audio) thay
   vì gửi đi. Không cần key của provider: key chưa đặt được hiển thị bằng giá
   trị thay thế như `FAL_KEY_NOT_SET` và liệt kê trong `missing_keys`, còn lần
   chạy thật dừng với `MISSING_KEY` cho tới khi bạn đặt key. Lệnh `media` cục bộ
   dừng trước khi chạy. Thêm `--estimate` để ước tính chi phí, và `--max-cost <usd>` để
   đặt trần chi phí; xem [Chi phí](#chi-phí-ước-tính-giới-hạn-chi-tiêu-và-biên-nhận).
3. **Chạy với `--json`** (hoặc `MULTIX_OUTPUT=json`). stdout đúng một dòng, là
   envelope `multix.result/v1`; output cho người đọc được giữ lại.
4. **Tự kiểm tra kết quả.** Thành công nghĩa là `ok: true`, `outputs` không rỗng
   và không có `warnings` (`EMPTY_OUTPUT`, `CONTENT_MISMATCH`, `UNREADABLE_MEDIA`).
5. **Khi lỗi** làm theo `error.hint` và `next[]`; đừng gửi lại job tính phí một
   cách mù quáng. multix không bao giờ tự gửi lại một lần submit tính phí mà
   provider có thể đã nhận: nó chỉ thử lại việc đọc trạng thái và tải file, và
   chỉ thử lại submit khi provider chứng minh chưa tạo gì (ví dụ lỗi 429).
6. **Job dài.** Dùng `--async` khi lệnh hỗ trợ, giữ job id và chạy lệnh status
   trong `next[]`.
7. **Lịch sử.** Mọi lần chạy được ghi cục bộ; xem [Lịch sử chạy](#lịch-sử-chạy).

## Envelope kết quả

```json
{
  "schema": "multix.result/v1",
  "ok": true,
  "command": "gemini generate",
  "provider": "gemini",
  "model": "gemini-2.5-flash-image",
  "model_requested": "gemini-2.5-flash-image",
  "model_resolved": "gemini-2.5-flash-image",
  "duration_ms": 8120,
  "outputs": [
    { "path": "gemini-image-1.webp", "bytes": 184220, "mime": "image/webp",
      "sha256": "…", "width": 1024, "height": 1024 }
  ],
  "usage": { "tokens": { "input": 12, "output": 1290, "total": 1302 } },
  "http": { "requests": 1, "errors": 0, "ms": 7900 },
  "history_id": "h_mfz3k2ab1c9d",
  "exit_code": 0,
  "next": []
}
```

| Trường | Ý nghĩa |
| --- | --- |
| `outputs[]` | File lần chạy đã ghi: path tương đối, kích thước, MIME đoán từ nội dung, SHA-256, `width`/`height` của ảnh, `duration_s` của media (cần ffprobe). |
| `warnings[]` | Vấn đề tìm thấy trong output, ví dụ file rỗng hoặc nội dung không khớp phần mở rộng. Khi dry run, `MISSING_KEY` nêu tên từng key chưa đặt. |
| `data` / `text` | stdout của lệnh: JSON đã parse, hoặc text tối đa 32 KB. |
| `error` | `code`, `message`, `retryable`, `retry_after_s`, `hint`, `http_status`, `env` (tên key khi thiếu key). Query string của URL trong `message` và `log` đều bị che, kể cả URL đầu vào đã ký mà provider lặp lại trong thông báo lỗi. |
| `usage` | Số liệu provider trả về: `tokens` (`input`, `output`, `total`, `thinking`), `cost_usd`, `credits` và các `metrics` dạng số khác theo key path. `sources.cost_usd` / `sources.credits` ghi nguồn của từng số (ví dụ `api.elevenlabs.io header.character-cost`). Không ước tính: số ước tính hoặc báo giá của provider (như `estimatedCost` của Runway) chỉ nằm trong `metrics`, không bao giờ được báo là `cost_usd` hay `credits`. `cost_usd` và `credits` là số đã tiêu cho lần chạy: số dư tài khoản (`apiCredit` của Leonardo từ `leonardo me`, credit còn lại hoặc credit đi kèm gói của HeyGen từ `heygen me`, `remainCredit` của TopView từ `topview credit`) không bao giờ được tính vào `credits` hay `cost_usd`. |
| `http` | Số request tới provider, số request lỗi và tổng thời gian. |
| `model_requested` / `model_resolved` | Một cặp lấy từ cùng một request, request sinh nội dung: request không phải GET đầu tiên thành công có nêu model trong body hoặc path, hoặc có path chứa model của lệnh (`fal run <model>`, `replicate run <model>`). `model_requested` là model request đó yêu cầu và `model_resolved` là model mà chính response của nó báo đã dùng (`model` cấp cao nhất, `modelVersion` của Gemini, hoặc các khóa đó bên trong `data`). Khi có fallback, cả hai lấy từ route thành công. Payload của poll, status và result không bao giờ được đọc làm model đã dùng. Nếu không có request sinh nội dung thành công, `model_requested` là model đầu tiên một request nêu, nếu không thì `--model` hoặc đối số `<model>`. `model_resolved` là `null` khi response đó không báo, và luôn là `null` khi dry run hoặc estimate; không bao giờ đoán. Trường `model` giữ để tương thích: model đầu tiên một request nêu, nếu không thì `--model` hoặc `<model>`. |
| `job` | `{ provider, id, attempt }` cho job mà lần chạy nhắm tới: job đang chạy (prediction của Atlas, job của Sume hoặc request fal mà lần chạy đang chờ), nếu không thì job được truyền cho lệnh (`fal result <model> <requestId>`, `replicate status <id>` và các lệnh đọc trạng thái khác, vẫn được nêu khi lần đọc lỗi, nên lần đọc lỗi thuộc về operation của job đó), nếu không thì id đầu tiên mà một lần submit thành công trả về (không tính upload file), nếu không nữa thì id đầu tiên mà một lần đọc trạng thái thành công trả về. `name` của operation Gemini (`models/<model>/operations/<id>`, lần chạy Veo), `dubbing_id` của ElevenLabs và `lipsync_id` của HeyGen là id job. Id của request thất bại chỉ nằm trong `provider_ids`. `provider` là nhóm lệnh, trừ lần chạy `speech` và `scene` mà nhóm vẫn là bộ định tuyến: khi đó là API host đã trả id (ví dụ `openrouter.ai`). `attempt` là 1, cộng thêm một cho mỗi lần gửi cùng submit đó thất bại trước đó (ví dụ một lệnh Gemini thử lại bằng key khác sau 429); lần đọc trạng thái thất bại không được tính. |
| `provider_ids` | Request id, job id hoặc prediction id provider trả về: 10 id đầu tiên, cộng thêm id của job khi lần chạy đã thấy nhiều id hơn trước lần submit (ví dụ upload nhiều input). |
| `request` | Với `--dry-run`: request lẽ ra đã được gửi. Giá trị header, các trường có tên dạng secret, cùng query string, fragment và `user:password@` của mọi URL (trong body và trong đối số `EXEC` của driver Codex) đều bị che; giá trị header duy nhất được hiển thị là `model` của Fish Audio (trong `header_values`), vì nó quyết định model nào chạy và bị tính phí, và không chứa secret. Header xác thực mà key chưa đặt cũng được hiển thị với giá trị thay thế (`Key FAL_KEY_NOT_SET`). |
| `missing_keys` | Với `--dry-run`: các biến còn thiếu khi dry run (key, và các id gửi kèm như `CLOUDFLARE_ACCOUNT_ID`). Khi đó `next[0]` là `multix check`. Không có trường này khi mọi thứ đã được đặt. |
| `estimate` | Giá ước tính trước khi chạy (với `--estimate`, `--max-cost`, hoặc với lệnh có bảng giá). `estimate_only: true` đánh dấu lần chạy `--estimate`. |
| `budget` | Với `--max-cost`: `ok`, `max_cost_usd`, `policy`, cùng `code` và `message` khi bị từ chối. |
| `cost` | Biên nhận chi phí của lần chạy (`multix.cost/v1`); xem [Biên nhận chi phí](#biên-nhận-chi-phí). |
| `next[]` | Lệnh nên chạy tiếp: lệnh status của job async, `multix check` khi lỗi key, `multix rerun <id>` khi lỗi tạm thời. Khi một lần chạy đã lưu một phần output trước khi request sau bị lỗi (`gemini generate --num-images N`), các file đã lưu vẫn nằm trong `outputs`, hint nói rõ điều đó, và `next[]` có lệnh chỉ yêu cầu phần còn thiếu thay vì rerun và trả tiền lại cho các file đó: đứng đầu khi lỗi tạm thời, đứng cuối với lỗi khác (sửa key, quota hoặc input trước). Khi một lần chạy fal, Atlas hoặc Sume lỗi hoặc dừng sau khi provider đã nhận job (giới hạn tốc độ, lỗi mạng, provider gặp sự cố hoặc lỗi key khi đọc trạng thái hay kết quả của job, hết thời gian chờ, tải file lỗi), `next[0]` là lệnh resume job đó và `next` không có `multix rerun`: job vẫn chạy và bị tính phí, nên `error.retryable` là `false` và hint dặn không chạy lại (chờ `retry_after_s` trước nếu có; sau lỗi key thì sửa key trước). Điều này không áp dụng khi chính job bị từ chối (input không hợp lệ, nội dung bị chặn) hoặc provider báo job thất bại hay đã hủy (fal báo request thất bại là `JOB_FAILED` kèm lý do của fal): lời khuyên thông thường vẫn giữ nguyên. Các provider khác vẫn đề xuất rerun. |

## Exit code và mã lỗi

| Exit | Nhóm | Mã lỗi | Cần làm |
| --- | --- | --- | --- |
| 0 | thành công | | |
| 2 | sai cú pháp hoặc input | `USAGE`, `INVALID_INPUT`, `BUDGET_EXCEEDED`, `BUDGET_UNPROVEN` | Sửa flag; chưa bị tính phí. Với lỗi ngân sách, chạy lệnh `--estimate` trong `next[]`. |
| 3 | key hoặc cài đặt | `MISSING_KEY`, `INVALID_KEY`, `CONFIG_ERROR`, `BINARY_MISSING` | `multix check`, đặt key có tên trong `error.env`. |
| 4 | tạm thời | `RATE_LIMITED`, `PROVIDER_UNAVAILABLE`, `NETWORK_ERROR` | Chờ `retry_after_s`, rồi `multix rerun <id>`, hoặc `next[0]` khi đã có file được lưu (`outputs`). Nếu fal, Atlas hoặc Sume đã nhận job, `next[0]` là lệnh resume job đó (không đề xuất rerun). |
| 5 | bị từ chối | `QUOTA_EXCEEDED`, `CONTENT_BLOCKED`, `MODEL_NOT_FOUND`, `NOT_FOUND`, `PROVIDER_REJECTED`, `JOB_FAILED`, `RESPONSE_TOO_LARGE` | Đổi input, model hoặc provider. |
| 6 | hết thời gian hoặc không rõ | `TIMEOUT`, `UNKNOWN_REMOTE_STATE` | Job có thể vẫn đang chạy: dùng lệnh status trong `next[]`. `UNKNOWN_REMOTE_STATE`: lần submit thất bại mà không chứng minh được provider đã từ chối (bị cắt kết nối, lỗi gateway 5xx) nên job có thể đã vào hàng đợi; kiểm tra danh sách request của provider trước khi submit lại. |
| 129, 130, 143 | đã hủy | `CANCELLED` | Lần chạy bị dừng bởi SIGHUP, Ctrl-C (SIGINT) hoặc SIGTERM sau khi đã dọn dẹp; không để lại gì. Chạy lại lệnh. Nếu request đã được gửi tới provider, hint sẽ nói rõ: lấy kết quả theo `provider_ids` trước khi chạy lại, nếu không có thể bị tính phí hai lần. Khi lệnh biết rõ hơn, hint sẽ cụ thể: job đã submit và đang chờ thì tiếp tục bằng `next[0]` (không chạy lại); submit bị dừng giữa chừng có thể đã được nhận với id chưa biết (kiểm tra console của provider trước); dừng trước khi submit thì không có gì bị tính phí. Tín hiệu thứ hai dừng lệnh trước khi dọn dẹp: lệnh vẫn kết thúc với exit code đó nhưng không có envelope, và có thể còn file tạm. |
| 1 | không rõ | `UNKNOWN` | Đọc `log[]` (các dòng stderr cuối). |

Các nhóm exit code này áp dụng ở agent mode (`--json` hoặc `MULTIX_OUTPUT=json`).
Không có chế độ đó, lệnh lỗi exit 1 như các phiên bản trước, trừ khi lệnh tự đặt
exit code riêng (lần chạy bị hủy giữ exit 128 + số hiệu signal ở cả hai chế độ), và
in thêm các
dòng `code:`, `hint:` và `next:` ra stderr. Ledger lịch sử luôn ghi mã lỗi.

## Chi phí: ước tính, giới hạn chi tiêu và biên nhận

Mọi lệnh provider có gửi request đều nhận ba flag chi phí:

- `--estimate` ước tính chi phí lần chạy và không bao giờ gọi API tính phí. Lệnh
  in chi phí thấp, dự kiến và cao (USD), số đơn vị đếm theo từng meter, rate id,
  URL nguồn và ngày `last_checked`, các giả định, rồi exit 0. Với `--json`,
  envelope có `estimate_only: true` và `estimate`.
- `--max-cost <usd>` từ chối an toàn trước khi gửi bất cứ thứ gì.
  `BUDGET_EXCEEDED`: mức trần vượt giới hạn. `BUDGET_UNPROVEN`: không rõ giá,
  hoặc mức trần chỉ là ước tính. Cả hai exit 2 khi có `--json`, và `next[]` gợi
  ý chính lệnh đó kèm `--estimate`.
- `--cost-policy strict|estimate` (dùng cùng `--max-cost`). `strict`, mặc định,
  chỉ cho qua mức trần đã chứng minh; `estimate` chấp nhận mức cao ước tính.

```text
$ multix elevenlabs tts --text "Xin chào thế giới" --estimate
Estimate: $0.00136 expected, $0.00136–$0.00136 range (proven ceiling)
  model: elevenlabs eleven_multilingual_v2
  text: 17 characters (17 after NFC), 22 UTF-8 bytes
  units: characters 17
  rate: elevenlabs/multilingual@api (list), checked 2026-10-26, https://elevenlabs.io/pricing/api
  Nothing was sent; no provider was billed.
```

### Lệnh có bảng giá

| Lệnh | Tính phí theo | Mức trần |
| --- | --- | --- |
| `gemini generate-speech` | Token văn bản đầu vào, token âm thanh đầu ra (25 token mỗi giây âm thanh) | Ước tính: model quyết định độ dài âm thanh, nên `--max-cost` cần `--cost-policy estimate`. |
| `gemini generate-music` | Giá cố định theo bài: $0.04 cho một clip `lyria-3-clip-preview`, $0.08 cho một bài `lyria-3.5`, $0.10 cho một bài hoặc một lượt chỉnh sửa `lyria-4`; biên nhận đếm số request | Đã chứng minh. `gemini music-live` đã ngừng (Google ngừng Lyria RealTime từ 2026-12-15) và từ chối với `CONFIG_ERROR`. |
| `elevenlabs tts` | Ký tự (Unicode code point đúng như khi gửi) | Đã chứng minh. `--previous-text` và `--next-text` chỉ được tính vào mức cao. |
| `elevenlabs sfx` | $0.12 mỗi phút âm thanh (`eleven_text_to_sound_v2`, model mặc định của API): theo `--duration-seconds` đã đặt (0.5 đến 30), hoặc 30 giây khi model tự chọn độ dài | Ước tính: ElevenLabs cũng ghi sound effects tính phí theo lần tạo và không công bố cách làm tròn, nên `--max-cost` cần `--cost-policy estimate`. Thời lượng ngoài 0.5 đến 30 là `unknown`. |
| `elevenlabs music` | $0.15 mỗi phút nhạc (`music_v1`, `music_v2`, `music_v2_5`): theo `--music-length-ms` (3000 đến 600000), khi chạy CLI là tổng `duration_ms` của các section hoặc chunk trong `--plan` đọc được, hoặc 10 phút khi model tự chọn độ dài | Ước tính, như `elevenlabs sfx`. Qua MCP, hoặc khi đi kèm `--prompt` hay `--music-length-ms`, `--plan` không được tính giá. |
| `elevenlabs transcribe` | $0.20 mỗi giờ âm thanh đầu vào (`scribe_v3`, `scribe_v2`, `scribe_v2_medical`), đo từ `--input` cục bộ bằng `ffprobe`; mức cao cộng thêm 5% và làm tròn lên cả phút | Chắc chắn. URL hoặc tệp không đọc được, và `scribe_v1` / `scribe_v1_experimental` đã ngừng hỗ trợ (không có giá công bố), là `unknown`. |
| `openrouter tts` | Giá OpenRouter của model: ký tự với đa số model, byte UTF-8 với Fish Audio, token với Gemini TTS, giây âm thanh đầu ra với Seed Audio | Đã chứng minh với giá theo ký tự và byte (`--instructions` chỉ được tính vào mức cao); ước tính với giá theo token và theo giây đầu ra. Văn bản phải truyền qua `--text`. |
| `fish tts` | Byte UTF-8 của văn bản đúng như khi gửi, kể cả tag; văn bản từ `--text`, hoặc khi chạy CLI là `--text-file` hay `--turns-file` đọc được (văn bản đã gắn tag do multix tạo) | Đã chứng minh. Qua MCP, văn bản từ file không được tính giá. |
| `fish voice-design` | Cố định $0.01 cho mỗi request thành công, bất kể prompt hay `--count`; biên nhận đếm số request | Đã chứng minh. |
| `openrouter transcribe` | Số giây âm thanh đầu vào, đo bằng `ffprobe` từ file `--input` cục bộ | Đã chứng minh. Mức cao cộng thêm 5% vào độ dài đo được và làm tròn lên tròn phút. Đầu vào là URL, file mà `ffprobe` không đọc được, hoặc model tính giá theo token sẽ là `unknown`. |
| `speech generate` | Giá của từng route, tính như `gemini generate-speech`, `elevenlabs tts` hoặc `fish tts`; văn bản từ `--text` hoặc `--text-file` | Như provider đó. Với Gemini, `--style` được tính vào mức cao; với ElevenLabs, `--extra elevenlabs.previous_text`/`next_text` được tính vào mức cao. Kế hoạch có `--fallback` được tính theo route đắt nhất và chỉ được chứng minh khi mọi route đều được chứng minh. Một route trên provider khác (OpenAI, MiniMax, Atlas) hoặc model ElevenLabs chưa có giá (`eleven_v3_conversational`) khiến cả lần chạy là `unknown`. Qua MCP, `text-file` không được tính giá. |
| `atlas 3d`, và `atlas run` với model 3D | Bảng giá trực tiếp của Atlas Cloud (`/api/v1/pricing/models`, được cache như `multix models --live`): mỗi model 3D một mức giá theo từng cấu hình. `atlas 3d` không đặt thiết lập nào ảnh hưởng đến giá, nên áp dụng giá với thiết lập mặc định của model; `atlas run` thu hẹp các cấu hình theo thiết lập mà `--input` đặt. `data.price` của prediction đã hoàn tất (số tiền Atlas đã tính) là `cost.actual_usd` (`provider_reported`) cho lần chạy có chờ kết quả và cho `atlas status`. Khi không có nó, nếu ước tính chỉ ra đúng một mức giá cho thiết lập của request, lần chạy thành công có chờ kết quả báo mức giá đó (`computed`, `actual_source: "list_price"`); lần submit `--async` thì không | Chỉ được chứng minh với model có một mức giá duy nhất mà Atlas không báo giá lại (Hi3D); các model khác là ước tính (Atlas báo giá cuối cùng lúc submit), nên `--max-cost` cần `--cost-policy estimate`. Khi không đọc được bảng giá, hoặc bảng giá cũ hơn 7 ngày, ước tính là `unknown`. Qua MCP, Atlas 3D không được tính giá. |
| `fal run` / `atlas run` với endpoint Kling 4.5 Preview | Số giây của `duration` được yêu cầu (mặc định 10) ở `resolution` được yêu cầu (mặc định 1080p): fal $0.049/giây ở 480p và $0.197/giây ở 1080p, giá niêm yết của Atlas $0.06006/giây và $0.22386/giây. Khi có `ATLASCLOUD_API_KEY`, CLI tính giá lần chạy Atlas bằng báo giá `POST /model/calculate` của chính Atlas cho request (miễn phí, riêng cho tài khoản, không bao giờ được cache). Ước tính của bản nháp 480p ghi lần chuyển lên 1080p như một khoản phí riêng | fal: được chứng minh. Atlas: ước tính, hoặc được chứng minh khi Atlas đã báo giá request. Lần chuyển đổi bản nháp (request không có độ dài bản nháp), `duration: null` của fal, `duration` ngoài khoảng hoặc `resolution` không được hỗ trợ là `unknown`. Qua MCP, id model lấy từ `args[0]`; báo giá Atlas chỉ có trên CLI. |
| `fal run` với endpoint Meshy 7.5, và `fal 3d` với model Meshy 7.5 | Giá niêm yết của fal cho cấu hình trong `--input` (kiểm tra ngày 2026-12-23): $0.80 cho model cơ bản, cộng $0.40 cho texture 2K (mặc định) hoặc 4K, hoặc $0.60 cho 8K, $0.20 cho hình học Ultra, $0.40 cho bản low-poly, $0.20 cho tự động gắn xương và $0.12 cho một hoạt ảnh | Được chứng minh. Tùy chọn endpoint không liệt kê, giá trị không có trong danh sách, hoặc `texture_model` khác `meshy-7` là `unknown`, và `detail` nêu tên tùy chọn đó. Các model `fal 3d` khác là `unknown`. Qua MCP và REST cũng vậy. |
| Các lệnh ảnh và video mà `multix generate` chuyển tới, với model mặc định (xem [Giá ảnh và video](#giá-ảnh-và-video)) | Theo ảnh, theo giây video, theo video hoặc theo megapixel, lấy từ trang giá của chính từng provider (`src/budget/media-rates.ts`, kiểm tra 2026-12-16) | Đã chứng minh khi request cố định số đơn vị và bậc giá (MiniMax, Runway, fal, Replicate, BytePlus Seedream, video Cloudflare, Veo trên OpenRouter khi có `--resolution` và `--duration`); là ước tính với ảnh Gemini, OpenAI và OpenRouter và video Gemini Omni (token tính thêm), BytePlus Seedance (tính theo token được báo) và khi không đặt kích thước hay độ phân giải (tính trên mọi bậc giá). |
| `atlas image`, `atlas image-to-image`, `atlas video`, `atlas image-to-video` | Bảng giá trực tiếp của Atlas Cloud (`/api/v1/pricing/models`, cache 24 giờ): giá mỗi ảnh (`/pic`) nhân `--num-images`, hoặc giá mỗi giây (`/s`) nhân `--duration` (thời lượng mặc định Atlas dùng để báo giá khi không đặt), ở các dòng khớp `--resolution`/`--size`. Không bao giờ dùng `base_price` của `/models`, vốn chỉ là cấu hình rẻ nhất. Bảng giá chỉ được tải khi lần chạy yêu cầu tính giá | Là ước tính với model Atlas báo giá lại lúc submit (phần lớn), nên `--max-cost` cần `--cost-policy estimate`. Đơn vị tính khác (token, megapixel), không đọc được bảng giá, hoặc bảng giá cũ hơn 7 ngày: `unknown`. Qua MCP, ảnh và video Atlas không được tính giá. |

Mọi lệnh hoặc model khác có trạng thái ước tính `unknown`, không bao giờ là $0,
và `--max-cost` từ chối chạy.

### Giá ảnh và video

`multix generate image|video --estimate` chạy lệnh của provider và tính giá
model mặc định của nó (áp dụng biến môi trường ghi đè như `REPLICATE_IMAGE_MODEL`).
Giá kiểm tra ngày 2026-12-16:

| Lệnh | Model mặc định | Giá (USD) | Nguồn |
| --- | --- | --- | --- |
| `gemini generate` | `gemini-3.1-flash-image` | $0.045 / $0.067 / $0.101 / $0.151 mỗi ảnh 0.5K / 1K / 2K / 4K, cộng token đầu vào và token văn bản/suy nghĩ | [Bảng giá Gemini API](https://aistudio.google.com/docs/pricing) |
| `gemini image-to-image` | `gemini-2.5-flash-image` | $0.039 mỗi ảnh, cộng token | như trên |
| `minimax generate`, `minimax image-to-image` | `image-01` | $0.0035 mỗi ảnh | [Bảng giá MiniMax](https://platform.minimax.io/docs/guides/pricing) |
| `minimax generate-video` | `MiniMax-Hailuo-2.3` | $0.28 (768P 6 s), $0.56 (768P 10 s), $0.49 (1080P 6 s, mặc định) mỗi video; 1080P 10 s không có giá | như trên |
| `openrouter generate` | `google/gemini-3.1-flash-image` | đầu ra ảnh $60 / 1M token: $0.0672 mỗi ảnh 1K (theo số token của Google), cộng token prompt/văn bản | [Endpoint OpenRouter](https://openrouter.ai/api/v1/models/google/gemini-3.1-flash-image/endpoints) |
| `openrouter image-to-image` | `google/gemini-2.5-flash-image` | $0.0387 mỗi ảnh, cộng token | như trên, cho model đó |
| `fal image` | `fal-ai/flux/schnell` | $0.003 mỗi megapixel, làm tròn lên theo từng ảnh | [Trang model fal](https://fal.ai/models/fal-ai/flux/schnell) |
| `fal video` | `fal-ai/kling-video/v1.6/standard/{text,image}-to-video` | $0.056 mỗi giây (5 hoặc 10 s) | [Trang model fal](https://fal.ai/models/fal-ai/kling-video/v1.6/standard/text-to-video) |
| `replicate image` | `black-forest-labs/flux-schnell` | $0.003 mỗi ảnh | [Trang model Replicate](https://replicate.com/black-forest-labs/flux-schnell) |
| `replicate video`, `cloudflare generate-video` | `prunaai/p-video` | $0.02 / $0.04 mỗi giây ở 720p / 1080p, chế độ draft $0.005 / $0.01 (video Cloudflare do Replicate tính tiền) | [Trang model Replicate](https://replicate.com/prunaai/p-video) |
| `byteplus generate`, `byteplus image-to-image` | `seedream-4-0-250828` | $0.03 mỗi ảnh đầu ra | [Bảng giá BytePlus ModelArk](https://docs.byteplus.com/en/docs/ModelArk/model-pricing) |
| `runway image` | `gen4_image` | 5 credit (720p) hoặc 8 credit (1080p) mỗi ảnh, $0.01 mỗi credit | [Bảng giá Runway API](https://docs.dev.runwayml.com/guides/pricing/) |
| `runway video` | `gen4.5` | 12 credit mỗi giây | như trên |
| `atlas image`, `atlas video` và dạng có ảnh đầu vào | `black-forest-labs/flux-schnell`, `bytedance/seedance-v1-pro-fast/*` | Bảng giá trực tiếp của Atlas | [Bảng giá Atlas](https://www.atlascloud.ai/pricing/models) |
| `gemini generate-video`, `gemini image-to-video` | `gemini-omni-1.2-flash` qua `--model` (model mặc định `gemini-omni-1.1-flash` không có giá) | đầu ra video $12 / 1M token: $0.0232 / $0.0695 / $0.1043 / $0.2085 mỗi giây ở 360p / 720p (mặc định) / 1080p / 4k, cộng token đầu vào; không đặt `--duration` thì tính tối đa 15 s, thời lượng dài nhất model có thể chọn | [Bảng giá Gemini API](https://aistudio.google.com/docs/pricing) |
| `openai generate`, `openai image-to-image` | `gpt-image-2` (Image API; `--driver codex` không được tính giá) | Chi phí đầu ra mỗi ảnh do OpenAI công bố: low $0.006 / $0.005, medium $0.053 / $0.041, high $0.211 / $0.165 ở 1024x1024 / 1024x1536 hoặc 1536x1024, cộng token văn bản và ảnh đầu vào; `--size auto` không được tính giá (model có thể chọn kích thước có cạnh tới 3840 px) | [Hướng dẫn tạo ảnh OpenAI](https://developers.openai.com/api/docs/guides/image-generation) |
| `openrouter image-to-video` | `google/veo-3.1` | $0.40 mỗi giây ở 720p/1080p, $0.60 ở 4K (có âm thanh, mặc định của Veo; không âm thanh $0.20 / $0.40); `--duration` 4, 6 hoặc 8, tối đa 8 s khi không đặt | [Model video OpenRouter](https://openrouter.ai/api/v1/videos/models) |
| `openrouter image-to-video` | `meta/muse-video-2` | Ảnh tham chiếu ở 720p, 4–30 giây, $0.08 mỗi giây. Chưa có giá riêng cho `--no-generate-audio`. | [Model video OpenRouter](https://openrouter.ai/api/v1/videos/models) |
| `byteplus video`, `byteplus image-to-video` | `dreamina-seedance-2-0-260128` (mặc định) hoặc [model Seedance 2.0, 2.5, 2.6 khác trong danh sách](/vi/commands/byteplus/#video-seedance) qua `--model`; tên cũ `seedance-2.0`, `-fast` và `-pro` được tính giá theo id mà multix gửi thay cho chúng | Ví dụ 5 s 16:9 theo giá niêm yết của chính BytePlus: $0.07 / $0.152 / $0.374 / $0.778 mỗi giây ở 480p / 720p / 1080p / 4K cho model mặc định, [giá các model khác](/vi/commands/byteplus/#video-seedance) ở trang BytePlus; tính theo video token mà BytePlus báo, tăng theo kích thước khung hình, nên là ước tính; mức cao dùng khung hình lớn nhất trong mọi tỷ lệ khung ở độ phân giải đó (cao hơn 16:9 tối đa 4,6%); `--duration -1` được tính tới video dài nhất model tạo được | [Bảng giá BytePlus ModelArk](https://docs.byteplus.com/en/docs/ModelArk/model-pricing) |
| `topview run` (route Topview T1, MiniMax H3, Wan 3.0, GPT Image 2) | route | `saleUnitUsd` của dòng khớp trong catalog công khai của TopView (cache 24 giờ, chỉ tải khi lần chạy yêu cầu tính giá) nhân số giây hoặc số ảnh; độ phân giải, thời lượng và chất lượng lấy từ `--input` hoặc mặc định API của route; kích thước pixel (WxH) trong `size` hoặc `aspect_ratio` của GPT Image 2 dùng bậc 4k; lần chạy có video tham chiếu (`video_url` của Topview T1, `reference_video` của Wan 3.0) không được tính giá, vì số giây đầu vào cũng bị tính phí; khoản phí được chốt bằng `charged_usd` | [Catalog TopView API Platform](https://platform.topview.ai/pricing) |

Không được tính giá, và lý do (`--estimate` báo `unknown` kèm lý do này; `--max-cost` từ chối):

| Lệnh | Lý do |
| --- | --- |
| `gemini generate-video`, `gemini image-to-video` (model mặc định) | Trang giá của Google có giá cho `gemini-omni-1.2-flash` nhưng không có cho model mặc định `gemini-omni-1.1-flash`; truyền `--model gemini-omni-1.2-flash`. Model Veo không được tính giá. |
| `openrouter image-to-video` (model khác) | Hiện chỉ có giá cho `google/veo-3.1` và `meta/muse-video-2`. |
| `leonardo generate`, `image-to-image`, `video`, `image-to-video`, `upscale` | Leonardo tính bằng API credit; số credit mỗi lần tạo chỉ có từ công cụ tính giá cần đăng nhập, và Leonardo không công bố giá USD mỗi credit hay mỗi lần chạy. Số credit mà lần chạy báo (`apiCreditCost`) được ghi vào `usage.credits`. |
| `cloudflare generate` | Workers AI tính flux-1-schnell theo ô 512x512 ($0.0000528) và theo step ($0.0001056), và Cloudflare không ghi kích thước ảnh đầu ra, nên không biết số ô. |
| `heygen model-video`, `heygen lipsync` | Bảng giá API của HeyGen chỉ mở sau khi đăng nhập, bài viết giá công khai không có giá dạng văn bản, và endpoint báo giá trả lời theo từng tài khoản. |
| `topview run` trên route Seedance | Tính theo completion token, mà TopView chỉ đếm sau khi chạy. Qua MCP, `topview run` không được tính giá. |
| `vieneu tts` | VieNeu tính token của gói theo ký tự (nhân hệ số engine và hệ số chung) và không công bố giá USD; lệnh ghi lại `tokens_charged` của VieNeu. Lần chạy `--mode local` dùng server của bạn, multix không thể biết chi phí. |

Biên nhận: khi provider báo khoản phí, biên nhận `cost` của lần chạy là `settled` với `actual_source: "provider_reported"`: `charged_usd` của TopView, và `usage.cost` của video OpenRouter ở lần đọc trạng thái (`openrouter video-status`), chốt operation mà lần submit đã bắt đầu.

### Bảng giá

Giá nằm trong một catalog có version (`multix.pricing/v1`,
[`src/budget/pricing-catalog.ts`](https://github.com/mrgoonie/multix-cli/blob/main/src/budget/pricing-catalog.ts)):
USD theo đơn vị, các khung giá có ngày hiệu lực (khuyến mãi và thay đổi đã lên
lịch), tier tính phí, `last_checked`, URL nguồn và cờ đã xác minh. Giá bị thiếu,
chưa xác minh, hoặc được kiểm tra lần cuối hơn 120 ngày trước sẽ thành
`unknown`. Trong vòng 24 giờ quanh một lần đổi giá, mức cao dùng giá cao hơn; giá kết thúc
trong vòng 24 giờ mà chưa biết giá tiếp theo sẽ là `unknown`.

Giá được kiểm tra ngày 2026-10-26, riêng Sound Effects, Music và Speech to Text của ElevenLabs ngày 2026-11-12, Fish S3 Pro ngày 2026-12-16 (`--estimate` hiển thị giá đang áp dụng):

| Rate id | Model | Giá (USD) |
| --- | --- | --- |
| `gemini/gemini-3.8-flash-tts@paid-standard` | `gemini-3.8-flash-tts` | $0,50 / 1 triệu token đầu vào, $9 / 1 triệu token âm thanh; từ 2027-01-01: $1 và $18 |
| `gemini/gemini-3.8-flash-lite-tts@paid-standard` | `gemini-3.8-flash-lite-tts` | $0,50 / 1 triệu token đầu vào, $6 / 1 triệu token âm thanh; từ 2027-01-01: $1 và $12 |
| `gemini/gemini-3.1-flash-tts-preview@paid-standard` | `gemini-3.1-flash-tts-preview` | $1 / 1 triệu token đầu vào, $20 / 1 triệu token âm thanh |
| `gemini/gemini-2.5-flash-preview-tts@paid-standard` | `gemini-2.5-flash-preview-tts` | $0,50 / 1 triệu token đầu vào, $10 / 1 triệu token âm thanh |
| `gemini/gemini-2.5-pro-preview-tts@paid-standard` | `gemini-2.5-pro-preview-tts` | $1 / 1 triệu token đầu vào, $20 / 1 triệu token âm thanh |
| `elevenlabs/multilingual@api` | `eleven_v4`, `eleven_v3`, `eleven_multilingual_v2` | $0,08 / 1.000 ký tự |
| `elevenlabs/flash-turbo@api` | `eleven_v4_turbo`, `eleven_flash_v2_5`, `eleven_flash_v2`, `eleven_turbo_v2_5`, `eleven_turbo_v2` | $0,04 / 1.000 ký tự |
| `elevenlabs/sound-effects@api` | `eleven_text_to_sound_v2` (chỉ `elevenlabs sfx`) | $0,12 / phút âm thanh |
| `elevenlabs/music@api` | `music_v1`, `music_v2`, `music_v2_5` (chỉ `elevenlabs music`) | $0,15 / phút nhạc |
| `elevenlabs/scribe@api` | `scribe_v3`, `scribe_v2`, `scribe_v2_medical` (chỉ `elevenlabs transcribe`) | $0,20 / giờ âm thanh đầu vào |
| `fish/s3-pro@api` | `s3-pro` | $15 / 1 triệu byte UTF-8 |
| `fish/s3-pro-free@api` | `s3-pro-free` | $0 (giới hạn của model miễn phí không được mô hình hóa) |
| `fish/s2-pro@api` | `s2.1-pro`, `s2-pro` | $15 / 1 triệu byte UTF-8 |
| (không có mục) | `s2.1-pro-free` | Không xác định: đã ngừng hỗ trợ, thay bằng `s3-pro-free`; Fish không còn niêm yết giá cho nó |
| `fish/s1@api` | `s1` | $15 / 1 triệu byte UTF-8 |
| `fish/drama-3@api` | `drama-3` | $10 / 1 triệu byte UTF-8 (khuyến mãi đến 2026-11-12T17:00Z), sau đó $50 |

Giá speech và transcription của OpenRouter được chép từ catalog model công khai
của OpenRouter (`/api/v1/models?output_modalities=speech` và
`?output_modalities=transcription`, cũng là danh sách mà `multix openrouter
speech-models` và `multix openrouter transcription-models` in ra), với rate id
`openrouter/<tên>@api` cùng model id và canonical slug mà OpenRouter liệt kê.
Danh sách đó chỉ hiện endpoint rẻ nhất của mỗi model, nhưng OpenRouter có thể
định tuyến request tới bất kỳ endpoint nào, nên mỗi giá là mức cao nhất trong
các endpoint của model (`/api/v1/models/<id>/endpoints`); ví dụ
`openai/whisper-large-v3-turbo` được tính $0,0000111/giây, không phải
$0,00000333/giây. Với giá theo ký tự, mức cao tính emoji và các ký tự astral khác
là hai ký tự.
Model transcription tính giá theo token (`google/gemini-3.5-transcribe`,
`openai/gpt-4o-transcribe`, `openai/gpt-4o-mini-transcribe`) và các model MAI
Transcribe, vốn không ghi rõ đơn vị giá, vẫn là `unknown`. Giá OpenRouter của
Fish Audio Drama 3 và Gemini 3.8 TTS kết thúc cùng lúc giá API gốc thay đổi
(2026-11-12 và 2027-01-01) và thành `unknown` cho đến khi được kiểm tra lại.

Giá Gemini là tier Standard trả phí; tier miễn phí không tốn tiền (Lyria không có tier miễn phí). Gói thuê bao
ElevenLabs trừ credit thay vì USD. Các rate `fish/*` tính giá cho API gốc của
Fish Audio (`fish tts`, `speech generate --provider fish`, `fish voice-design`); model `fish-audio/*`
của OpenRouter có rate `openrouter/*` riêng (`openrouter tts`, `speech generate --provider openrouter`),
và multix không bao giờ tự chuyển giữa hai route.

### Biên nhận chi phí

Mọi envelope `--json` của lệnh provider, cùng mục lịch sử của nó, mang một biên
nhận `cost` (`multix.cost/v1`):

| Trường | Ý nghĩa |
| --- | --- |
| `operation_id` | Thao tác logic mà lần chạy thuộc về; xem `MULTIX_OPERATION_ID` bên dưới. |
| `role` | `charge` (đã gửi request tính phí), `observation` (chỉ đọc trạng thái hoặc tải file) hoặc `none` (không gửi gì). |
| `status` | `settled` (provider báo, hoặc $0 vì không gửi gì hay provider từ chối mọi request tính phí bằng lỗi 4xx), `computed` (usage đo được nhân giá trong catalog), `uncertain` (đã gửi request tính phí rồi lần chạy lỗi hoặc bị cắt), `unknown`. |
| `estimate` | Khoảng ước tính trước khi chạy ở dạng rút gọn, kèm rate id, nguồn và `last_checked`. |
| `provider_reported` | `cost_usd` và `credits` đúng như provider báo; `null` khi không báo, và `null` không có nghĩa là $0. |
| `actual_usd`, `actual_source` | Chi phí thực và nguồn của nó: `provider_reported`, `computed_from_usage`, `list_price` (giá niêm yết của provider cho đúng request này, khi provider không báo chi phí: prediction 3D của Atlas Cloud không có `data.price`), `no_request` hoặc `refused`. `null` khi không rõ hoặc không chắc chắn. |
| `measured` | Số đơn vị dùng để tính chi phí thực. |
| `variance_usd` | Chi phí thực trừ chi phí dự kiến. |
| `max_cost_usd`, `policy` | Giới hạn `--max-cost` và policy, khi có đặt. |

Ở chế độ text, lệnh in một dòng biên nhận `Cost: …` ra stderr.

`MULTIX_OPERATION_ID` đặt tên cho thao tác logic, để các lần chạy của nó chỉ
được tính một lần: poll trạng thái và tải file không cộng thêm gì, biên nhận gửi
lại chỉ tính một lần, con số provider báo sẽ chốt chi phí của thao tác, và chỉ
mỗi lần submit tính phí riêng biệt (submit lại thì bị tính phí lại) mới cộng
thêm chi phí. Lần chạy không gửi gì không bao giờ làm giảm chi phí của thao tác. Mặc định là
`<provider>:<id>`, trong đó id là `job` của lần chạy (không bao giờ trỏ tới file
đầu vào đã tải lên hay một lệnh gọi bị từ chối), nếu không có thì là id đầu tiên
mà bất kỳ phản hồi nào trả về, hoặc `run:<history id>` khi provider không trả id. Hãy
đặt biến này trong shell cho lần chạy đó; `.env` của project không đặt được.

## Lịch sử chạy

Mỗi lệnh provider ghi thêm một dòng vào `~/.multix/history.jsonl` (quyền file
0600, xoay vòng ở 20 MB): id, thời điểm, thời lượng, lệnh, provider, model (`model_requested`, `model_resolved`, `job`),
argv (giá trị của option có tên kiểu key, token, secret hoặc password bị che; `user:password@`
và query string của mọi URL, dù là cả đối số, dạng `--opt=<url>` hay nằm trong văn bản, có tham số
mang tên kiểu credential như `sig`, `token`, `key`, `auth`, `policy`, `X-Amz-*`, `X-Goog-*` cũng bị che;
query thường như `watch?v=` được giữ để `multix rerun` chạy lại được; `next[]` dùng cùng argv này),
kết quả và mã lỗi, output kèm kích thước và hash, usage của provider (tokens,
cost, credits, metrics), số liệu HTTP và id phía provider. Key và signed URL
không bao giờ được ghi.

```bash
multix history                      # 20 lần chạy gần nhất
multix history --failed --since 1d  # các lần lỗi trong ngày
multix history show last            # một lần chạy đầy đủ (id, tiền tố id, last, last-N)
multix history stats --by model     # số lần, tỉ lệ thành công, p50/p90, cost, credits, tokens
multix rerun h_mfz3k2ab1c9d         # chạy lại (tham số thêm được nối vào sau)
```

`history stats` bỏ qua các lần chạy `--dry-run` và `--estimate`, và tính chi phí
và credits của mỗi thao tác một lần (chi phí và credits của một task chỉ hiện
một lần, thường ở dòng của lần submit, dù bao nhiêu lần `status` lặp lại chúng),
chỉ từ các con số đã biết; `cost_uncertain_ops` và
`cost_unknown_ops` đếm số thao tác có chi phí không chắc chắn hoặc không rõ, nên
khi có một trong hai thì `cost_usd` chỉ là cận dưới.

`MULTIX_HISTORY=0` tắt ledger. `MULTIX_HISTORY_FILE` đổi vị trí file (chỉ trong
shell hoặc `~/.multix/.env`, không nhận từ `.env` của project).

`multix history sync` tải ledger lên một multix server để
[báo cáo sử dụng](/vi/guides/usage-and-budgets/#thêm-lượt-chạy-từ-cli). Lệnh chỉ chạy
khi bạn yêu cầu và không bao giờ gửi tham số, đường dẫn hay nội dung lỗi.

`multix library list`, `get` và `download` tìm lại file cũ trong
[thư viện media](/vi/guides/media-library/) của một multix server. Hãy giữ `ref`
của file (`multix://media/med_…`): liên kết hết hạn, tham chiếu thì không.
Truyền `ref` đó, hoặc `@project/alias`, ở bất cứ chỗ nào lệnh nhận file media
(`--ref multix://media/med_…`); lệnh tải file về trước và liệt kê nó trong
`media_inputs`. Trong prompt, nó chỉ là chữ. `multix library actions <id>` liệt kê
các lệnh nhận một file, còn `multix library resolve <ref>` cho biết tham chiếu
đang chỉ đến phiên bản nào. Xem
[Dùng file của bạn trong lệnh](/vi/guides/media-library/#dùng-file-của-bạn-trong-lệnh).

Trước khi trả tiền cho một kết quả mà người dùng có thể đã có, hãy tìm nó:
`library list -q`, rồi `library provenance <id>` để xem prompt và cài đặt. Nếu có nhiều
file phù hợp, hãy hỏi người dùng muốn file nào. `library lineage`, `uses`, `versions` và
`compare` cho thấy các file liên quan với nhau ra sao. `library rerun <id> --preview` cho
biết giá và những gì còn thiếu để tạo lại file; không có `--preview` thì đó là một lần
chạy mới có tính phí. Đừng tự điền giá trị còn thiếu hay model đã ngừng: hãy hỏi.
`--reuse` trả lại một kết quả giống hệt đã có mà không tốn thêm tiền. Xem
[File được tạo thế nào](/vi/guides/media-library/#file-được-tạo-thế-nào).

`multix library edit`, `tags`, `folders`, `projects` và `collections` gắn nhãn và sắp
xếp file,
`multix library upload <files...>` thêm file, còn
`multix library sync on` gửi file của các lần chạy sau tới đó. Chỉ dùng khi người
dùng yêu cầu. Khi server từ chối một request, `error.remote_code` giữ mã lỗi của
chính server, như `storage_not_configured`. Khi đó `error.code` cho biết loại từ chối:
`INVALID_KEY` (API key của server), `CONFIG_ERROR` (thiếu scope hoặc chưa cấp quyền cho
workflow), `BUDGET_EXCEEDED` (ngân sách hoặc mức trần chi phí trên server) hay
`INVALID_INPUT`. Đừng tìm cách vượt qua quyền còn thiếu hoặc ngân sách: hãy báo người dùng.

`multix library shares create <file>` tạo liên kết công khai mà bất kỳ ai cũng mở được.
Chỉ làm khi người dùng yêu cầu chia sẻ file đó: nói rõ ai xem được và đến khi nào, rồi
đưa cho họ `data.url`, chỉ hiện một lần. Khi `originals_public` là true, hãy báo
rằng file vốn đã công khai ở địa chỉ của bucket, nên thu hồi liên kết không lấy lại
được. Không bao giờ đặt mật khẩu vào đối số: dùng `--password-file`.

`multix library trash add <ids...>` ẩn file và `trash restore` đưa file trở lại; hãy
chạy với `--dry-run` trước và báo cho người dùng những liên kết công khai nào sẽ ngừng
hiển thị file. `library cleanup` và `trash purge` in bản xem trước kèm `plan`. Hãy cho
người dùng xem, và chỉ chạy lại với `--plan` khi họ đồng ý đúng những gì đã xem. Xóa
hẳn không hoàn tác được: đừng tự chọn file để xóa, tự thêm `--skip-wait` hay tìm cách
vượt qua blocker. Xem [Thùng rác và dọn dẹp](/vi/guides/media-library/#thùng-rác-và-dọn-dẹp).

`multix library backups create` ghi một bản sao lưu đã mã hóa của các bản ghi trong thư
viện. Khóa khôi phục chỉ dành cho người dùng: hãy để họ tạo bằng `backups key --save-to
<file>`, không bao giờ in ra hay đọc file đó. Trước khi chạy `backups restore <backup>`, hãy
chạy với `--preview`; khi gặp `storage_map_needed`, hãy hỏi file đang ở đâu thay vì tự chọn
`--map`. Khôi phục `partial` thoát với mã `1`: hãy báo còn thiếu gì. Xem
[Sao lưu thư viện](/vi/guides/library-backups/).

Khi nhiều bước trả phí phụ thuộc nhau, hãy dùng
[workflow](/vi/guides/workflows/) trên server thay vì một chuỗi lệnh:
`multix workflow plan <skill> --input name=value` cho xem từng bước và giá của cả
lần chạy mà không khởi động gì. Hãy đưa kế hoạch cho người dùng và để họ cấp quyền
cho đúng revision và digest; đừng cấp quyền thay họ. Sau `multix workflow run`, bước
nằm trong `unresolved_steps` có thể đã tốn tiền: báo cho người dùng và kiểm tra job
của nó trước khi chạy lại bất cứ thứ gì.

`multix catalog usage` nhóm cùng ledger này theo offering, provider, model, task
hoặc lệnh, còn `multix catalog compare` báo giá đúng một request trên nhiều
offering trước khi chạy; xem [Danh mục](/vi/commands/catalog/).

## Quy trình lệnh an toàn

- Không in hoặc yêu cầu giá trị secret; `multix check` cho biết key nào đã đặt.
- Dùng `--input`, `--output` và provider flags rõ ràng khi cần tái lập kết quả.

## Bản đồ khả năng

| Nhu cầu | Bắt đầu từ |
| --- | --- |
| So sánh provider, model và giá cho đúng một request; usage, rating và ghi chú của bạn | [Danh mục](/vi/commands/catalog/) |
| So sánh hoặc chọn provider của cùng model và tier theo chính sách của bạn (`routing` trong envelope) | [Định tuyến provider](/vi/guides/provider-routing/) |
| Phân tích hoặc transcribe file | [Gemini](/vi/commands/gemini/) |
| Speech từ mọi provider TTS: so sánh model theo ngôn ngữ, một kiểu request | [Speech](/vi/commands/speech/) |
| Sinh/sửa ảnh, speech hoặc transcription | [OpenAI](/vi/commands/openai/) |
| Ảnh, video, speech hoặc music MiniMax | [MiniMax](/vi/commands/minimax/) |
| Ảnh, image-to-video, giọng nói hoặc transcription qua routing | [OpenRouter](/vi/commands/openrouter/) |
| Leonardo image ID, video hoặc upscale job | [Leonardo](/vi/commands/leonardo/) |
| Seedream, Seedance, reference video hoặc 3D | [BytePlus](/vi/commands/byteplus/) |
| Workers AI image/speech hoặc AI Gateway video | [Cloudflare](/vi/commands/cloudflare/) |
| Voice workflow, dubbing hoặc audio generation | [ElevenLabs](/vi/commands/elevenlabs/) |
| Speech qua API gốc của Fish Audio: Drama 3, hội thoại nhiều giọng, từ điển phát âm | [Fish Audio](/vi/commands/fish/) |
| Giọng nói tiếng Việt trên VieNeu Cloud API v4 (hosted), streaming hoặc job văn bản dài tiếp tục được; hoặc trên server VieNeu-TTS của bạn | [VieNeu](/vi/commands/vieneu/) |
| Bất kỳ model queue fal.ai, ảnh hoặc video | [fal.ai](/vi/commands/fal/) |
| Tạo 3D bằng WaveSpeedAI Seed3D, Tripo, Hunyuan Rapid hoặc Meshy; hỗ trợ job bất đồng bộ | [WaveSpeedAI](/vi/commands/wavespeed/) |
| Bất kỳ model Atlas Cloud nào, hoặc job ảnh/video/âm thanh/3D bất đồng bộ cần tiếp tục sau | [Atlas Cloud](/vi/commands/atlascloud/) |
| Bất kỳ model Replicate, ảnh hoặc video; tiếp tục/hủy theo prediction ID | [Replicate](/vi/commands/replicate/) |
| Video Runway Gen-4.5 / Gen-4 Turbo hoặc ảnh Gen-4; tiếp tục/hủy theo task ID | [Runway](/vi/commands/runway/) |
| Video avatar từ prompt (Video Agent) hoặc kịch bản chính xác, dịch video, lipsync | [HeyGen](/vi/commands/heygen/) |
| Mọi model ảnh hoặc video trong catalog của Sume (gồm lip-sync và phụ đề) với một key; tiếp tục/hủy theo job ID | [Sume](/vi/commands/sume/) |
| Video marketing sản phẩm từ URL hoặc tư liệu, avatar nói hoặc avatar cầm sản phẩm, ảnh sản phẩm; các model của TopView API Platform | [TopView](/vi/commands/topview/) |
| Ảnh hoặc video của nhiều nhà cung cấp (Seedance, Veo, Kling, ảnh Gemini, Seedream) bằng một key của bên bán lại; báo giá; tiếp tục theo task ID | [ToAPIs](/vi/commands/toapis/) |
| Tạo và chỉnh sửa ảnh trả theo lượng dùng (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) bằng một key cổng API kèm báo giá trước khi chạy | [IteraCompute](/vi/commands/iteracompute/) |
| Ảnh hoặc chỉnh sửa ảnh Muse Image 2, video có âm thanh Muse Video 2, chuyển giọng nói thành văn bản Muse Voice Transcribe (có tách người nói), hoặc hộp và mask Segment Anything (SAM 3.1) bằng một key Meta; tiếp tục video theo ID | [Meta](/vi/commands/meta/) |
| Convert tài liệu hoặc tối ưu media local | [Media và tài liệu](/vi/commands/media-and-documents/) |
| Tự cập nhật CLI | [Tổng quan lệnh](/vi/commands/#tự-cập-nhật) |

Khi khác với tài liệu đã lưu, hãy coi `--help` và `multix check` chạy thành công
là nguồn chính xác nhất.

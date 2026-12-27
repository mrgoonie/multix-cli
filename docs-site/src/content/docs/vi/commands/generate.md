---
title: Generate (mọi provider)
description: Tạo ảnh, video, lip-sync, upscale và 3D trên mọi provider với một bộ flag, routing tường minh, và kiểm tra input trước mọi request.
---

`multix generate <task>` gom tạo ảnh, video, lip-sync, upscale và 3D của 15
provider sau cùng một bộ flag. Nó không thay thế lệnh của từng provider; nó
ánh xạ request của bạn sang lệnh provider phục vụ được và chạy lệnh đó, nên
kiểm tra input, `--estimate` / `--max-cost`, polling, tải file, history và
envelope `multix.result/v1` đều là của chính lệnh provider. Mỗi provider cần
key riêng (xem [Biến môi trường](/vi/reference/environment/)).

Task: `image` (text-to-image, hoặc sửa ảnh với `--image`), `video`
(text-to-video, hoặc image-to-video với `--image` và tùy chọn `--end-image`,
hoặc ảnh tham chiếu qua `--reference-image` khi định tuyến Kling 4.5 Preview),
`lipsync`, `upscale`, `3d` (text-to-3D từ prompt, hoặc image-to-3D từ một hay
nhiều góc nhìn `--image`).

Provider: `gemini`, `minimax`, `openai`, `openrouter`, `leonardo`,
`byteplus`, `cloudflare`, `fal`, `atlas`, `replicate`, `runway`, `sume`,
`topview`, `heygen`, `wavespeed`.

## Tìm model

```bash
multix models --task video --live                 # mọi provider phục vụ task, kèm model của nó
multix models --task video --live --ready --json  # chỉ provider đã có key, dạng JSON
```

Với `--live` và một task của generate, JSON có thêm `providers`: mỗi provider
phục vụ task là một mục, dù có key hay không.

```json
{
  "provider": "atlas",
  "task": "video",
  "ready": false,
  "keys": ["ATLASCLOUD_API_KEY"],
  "command": "multix generate video --provider atlas --model <id>",
  "default_model": "bytedance/seedance-v1-pro-fast/text-to-video",
  "any_model": true,
  "source": { "kind": "live", "state": "fresh", "url": "https://api.atlascloud.ai/api/v1/models", "fetched_at": "2026-11-07T07:00:00.000Z" },
  "models": [{ "id": "bytedance/seedance-v1-pro-fast/image-to-video", "label": "Seedance V1 Pro Fast", "tasks": ["image-to-video"] }]
}
```

`source.kind` là `live` khi đã đọc được catalog của provider (fal, OpenRouter,
Atlas Cloud, Replicate, Leonardo, Sume, TopView; được cache như các catalog
`--live` khác) và `static` trong trường hợp còn lại. Danh sách cần key, hoặc
lần đọc bị lỗi, sẽ quay về các model multix đã biết, kèm lý do trong
`source.error`. `tasks` là các task năng lực mà model phục vụ (`image`,
`image-edit`, `video`, `image-to-video`, `lipsync`, `upscale`, `3d`).
`any_model` nghĩa là lệnh nhận bất kỳ model id nào của provider. Với `3d`,
danh sách của Atlas Cloud là danh sách model 3D kèm giá đọc trực tiếp; fal,
WaveSpeedAI và BytePlus liệt kê các preset multix đã kiểm tra với schema của
từng endpoint, và chỉ những preset đó chạy được qua `generate`.

## Chạy

```bash
multix generate image "a red fox" --provider fal --aspect-ratio 16:9 --output fox.png
multix generate image "make it night" --provider openai --image day.png
multix generate video "waves at dusk" --model atlas:bytedance/seedance-v1-pro-fast/image-to-video --image frame.png
multix generate video "slow pan" --provider byteplus --image a.png --end-image b.png --duration 5 --no-generate-audio
multix generate lipsync --provider heygen --video in.mp4 --audio line.wav --output out.mp4
multix generate upscale --provider leonardo --image <leonardo-image-id>
multix generate 3d "a wooden chest" --provider fal --model meshy/v7.1/text-to-3d --output chest.glb
multix generate 3d --provider wavespeed --image front.png --image left.png --model tripo3d/h3.1/multiview-to-3d
```

| Flag | Ý nghĩa |
| --- | --- |
| `--provider <id>` | Provider. Bắt buộc, trừ khi `--model <provider>:<model>` đã nêu. Không có gì tự chọn thay bạn, trừ khi bạn truyền `--route`. |
| `--model <id>` | Model id, hoặc `<provider>:<model>`. Mặc định là model mặc định của lệnh provider. |
| `--image <path\|url>` | Ảnh đầu vào, lặp lại được: sửa ảnh, frame đầu, chủ thể lip-sync, nguồn upscale, góc nhìn của vật thể cho 3D. |
| `--end-image <path\|url>` | Frame cuối của lần chạy image-to-video (cần `--image`). |
| `--reference-image <url>` | 1–9 URL HTTPS công khai theo thứ tự cho `--model kling-v4.5-preview` với `--route` (chỉ fal). Lặp lại cờ này cho từng ảnh. Không dùng chung với `--image` hoặc `--end-image`. |
| `--video`, `--audio` | Video nguồn và track âm thanh (lip-sync). |
| `--aspect-ratio`, `--resolution`, `--duration`, `--num-images` | Được ánh xạ sang flag và giá trị riêng của provider. |
| `--generate-audio` / `--no-generate-audio` | Âm thanh cho model video có tạo âm thanh. |
| `--route <policy>`, `--route-providers`, `--route-region` | Để `priority`, `price`, `latency` hoặc `reliability` chọn trong số provider bạn duyệt, cho một model portable; xem [Định tuyến provider](/vi/guides/provider-routing/). |
| `--route-fallback`, `--route-attempts <n>` | Thử provider được duyệt tiếp theo sau một lần từ chối chứng minh rằng chưa mua gì. Tắt trừ khi `MULTIX_ROUTE_FALLBACK=true`; cần `--max-cost`. |
| `--output <path>` | Lưu kết quả tại đây (sao chép từ file của lệnh provider khi lệnh đó không có `--output`). |
| `--async` | Gửi job và trả về job id cùng lệnh resume thay vì chờ. |
| `--wait-timeout <ms>` | Thời gian chờ. Mặc định: `MULTIX_WAIT_TIMEOUT`, nếu không thì theo lệnh provider. |
| `--json`, `--dry-run`, `--estimate`, `--max-cost`, `--cost-policy` | Chuyển cho lệnh provider. `--max-cost` bị từ chối khi lệnh đó không áp được. |

`--estimate` định giá model ảnh và video mặc định của gemini (ảnh), openai (`gpt-image-2`), minimax, openrouter (ảnh và video `google/veo-3.1`), fal, replicate, byteplus (ảnh và các [model Seedance trong danh sách](/vi/commands/byteplus/#video-seedance)), runway, cloudflare (video), atlas, sume và toapis theo bảng giá của chính provider, cùng video Gemini với `--model gemini-omni-1.2-flash` và `topview run` trên các route tính theo giây hoặc theo ảnh. Model video mặc định của Gemini, Leonardo, ảnh Cloudflare, HeyGen và route Seedance của TopView vẫn là `unknown` (không bao giờ là $0), nên `--max-cost` từ chối chúng; xem [Giá ảnh và video](/vi/reference/for-ai-agents/#giá-ảnh-và-video) để biết giá, nguồn và lý do.

Khi chọn `--provider openrouter`, lệnh `generate video` nhận một URL HTTPS
công khai qua `--image` để đặt khung hình đầu. Có thể thêm `--end-image` cho
khung hình cuối. Để dùng ảnh tham chiếu theo thứ tự, gọi
[`multix openrouter i2v`](/vi/commands/openrouter/#job-image-to-video) với
`--ref-image`. Nếu model hỗ trợ, dùng `--generate-audio` hoặc
`--no-generate-audio` để bật hoặc tắt tiếng. Khi bỏ qua hai tùy chọn này, lệnh
giữ mặc định của nhà cung cấp. `--dry-run` không kiểm tra quyền truy cập theo khu vực.

Request mà lệnh provider không nhận được (task không hỗ trợ, flag không có
tương đương, file local khi cần URL) sẽ lỗi `CONFIG_ERROR` (exit 3) trước mọi
request, nêu từng trường và các provider làm được task đó.

## Output

Envelope là `multix.result/v1` của lệnh provider, thêm `route`:

```json
{
  "schema": "multix.result/v1",
  "ok": true,
  "command": "fal image",
  "provider": "fal",
  "route": {
    "via": "generate",
    "task": "image",
    "provider": "fal",
    "command": "fal image",
    "args": ["a red fox", "--image-size", "landscape_16_9", "--json"]
  },
  "model": "fal-ai/flux/schnell",
  "outputs": [{ "path": "fox.png", "mime": "image/png" }]
}
```

## Phạm vi hỗ trợ

| Task | Provider |
| --- | --- |
| image | gemini, minimax, openai, openrouter, leonardo, byteplus, cloudflare, fal, atlas, replicate, runway, sume, topview |
| sửa ảnh (`image --image`) | gemini, minimax, openai, openrouter, leonardo, byteplus, atlas, runway, sume |
| video | gemini, minimax, leonardo, byteplus, cloudflare, fal, atlas, replicate, runway, sume, topview, heygen |
| image-to-video (`video --image`) | gemini, minimax, openrouter, leonardo, byteplus, fal, atlas, replicate, runway, sume, topview, heygen |
| lipsync | heygen, sume |
| upscale | leonardo (chỉ image id của Leonardo) |
| 3d | atlas, byteplus (Hyper3D Gen2, Hitem3d 2.0), fal, wavespeed (chỉ preset đã kiểm tra) |

### 3D

`generate 3d` chạy `atlas 3d`, `byteplus generate-3d`, `fal 3d` hoặc
`wavespeed 3d` và nhận prompt, `--image` (lặp lại được), `--model`, `--output`,
`--async` và `--wait-timeout`. Trước mọi lần upload hay request, nó kiểm tra
hình dạng input mà model nhận: model text cần prompt và không có ảnh, model ảnh
cần một ảnh và không có prompt, model multiview cần 2-4 ảnh (Tripo) hoặc 1-4
(Meshy), Hitem3d cần ít nhất một ảnh, BytePlus tối đa 5 ảnh. Trên fal và
WaveSpeedAI, model ngoài các preset đã kiểm tra bị từ chối; hãy dùng `fal run`
hoặc `wavespeed run` cho model đó. Atlas Cloud kiểm tra request theo schema mà
model công bố.

Trên fal, [Meshy v7.5](/vi/commands/fal/) có giá đã chứng minh nên dùng được
`--max-cost`. Các model fal khác, WaveSpeedAI và BytePlus 3D chưa có giá, còn giá
niêm yết của Atlas Cloud chỉ là ước tính: `--max-cost` từ chối chúng với
`BUDGET_UNPROVEN` (exit 2) trước khi gửi bất cứ gì.
Atlas Cloud chấp nhận nó khi có `--cost-policy estimate`, và chỉ với model có
giá trong bảng giá 3D của Atlas (`multix models --task 3d --live` cho biết model
nào); model không có trong bảng giá vẫn bị từ chối.

Với những gì ngoài bảng này (ví dụ `fal run` với input tùy ý), hãy chạy trực
tiếp lệnh provider.

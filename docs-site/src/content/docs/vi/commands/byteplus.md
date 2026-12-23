---
title: Lệnh BytePlus
description: Dùng BytePlus ModelArk cho ảnh Seedream, video Seedance, reference video và asset 3D.
---

Lệnh BytePlus cần `BYTEPLUS_API_KEY` (hoặc fallback `ARK_API_KEY`).

## Ảnh Seedream

```bash
multix byteplus generate \
  --prompt "Studio product photo" --size 2K --aspect-ratio 16:9 \
  --output product.png

multix byteplus i2i \
  --prompt "Make it cyberpunk" --ref ./photo.jpg --output cyberpunk.png
```

Hai lệnh ảnh nhận nhiều ảnh tham chiếu local hoặc URL qua `--input-image` hoặc
`--ref` khi option tương ứng được dùng.

## Video Seedance

Text-to-video, image-to-video và reference-to-video có thể chạy đến khi hoàn
tất hoặc submit task với `--async`. Giữ task ID rồi dùng `status` để poll hoặc
tải MP4.

```bash
multix byteplus video --prompt "Ocean waves" --resolution 1080p --duration 8 --async
multix byteplus i2v ./photo.jpg --prompt "Camera pans left" --async

multix byteplus r2v \
  --prompt "Reveal the product in Image 1 with the camera move of Video 1" \
  --ref-image ./hero.jpg \
  --ref-video ./motion.mp4 --async

multix byteplus status <taskId> --wait --download --output reveal.mp4
```

Model mặc định là `dreamina-seedance-2-0-260128`; truyền `--model <id>` (hoặc đặt
`BYTEPLUS_VIDEO_MODEL`) để dùng model khác. ID và giới hạn lấy từ
[danh sách model](https://docs.byteplus.com/en/docs/ModelArk/1330310) và
[API tạo task](https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api)
của BytePlus, giá lấy từ [bảng giá](https://docs.byteplus.com/en/docs/ModelArk/model-pricing)
(ví dụ 5 s 16:9 không có video đầu vào), đọc ngày 2026-12-23:

| Model ID | Độ phân giải | Thời lượng | Ảnh / video / audio tham chiếu | $ mỗi giây ở 480p / 720p / 1080p / 4K |
|---|---|---|---|---|
| `dreamina-seedance-2-0-260128` (mặc định) | 480p, 720p, 1080p, 4K | 4-15 s | 9 / 3 / 3 | 0.07 / 0.152 / 0.374 / 0.778 |
| `dreamina-seedance-2-0-fast-260128` | 480p, 720p | 4-15 s | 9 / 3 / 3 | 0.056 / 0.12 |
| `dreamina-seedance-2-0-mini-260615` | 480p, 720p | 4-15 s | 9 / 3 / 3 | 0.036 / 0.076 |
| `dreamina-seedance-2-5-260628` | 480p, 720p, 1080p, 4K | 4-30 s | 30 / 10 / 10 | 0.1028 / 0.2312 / 0.5686 / 0.9136 |
| `dreamina-seedance-2-5-flash-261115` | 480p, 720p | 4-30 s | 10 / 5 / 5 | 0.068 / 0.152 |
| `dreamina-seedance-2-6-261215` | 720p, 1080p, 4K | 4-30 s | 30 / 10 / 10 | – / 0.2528 / 0.622 / 1.0108 |
| `dreamina-seedance-2-6-flash-261215` | 480p, 720p, 1080p | 4-30 s | 10 / 5 / 5 | 0.05 / 0.1016 / 0.2042 |

- Tất cả đều nhận văn bản, khung hình đầu, khung hình đầu và cuối, hoặc tham
  chiếu, và sinh audio trừ khi bạn truyền `--no-audio`.
- `--resolution` mặc định là 1080p, hoặc 720p với model không có 1080p.
  `--duration` mặc định là 8; `-1` để model tự chọn độ dài.
- multix từ chối độ phân giải hoặc thời lượng mà model trong bảng không nhận
  trước khi gửi bất cứ gì. Giá trị `--model` khác, như endpoint ID, được chuyển
  thẳng, không kiểm tra và không có giá.
- Seedance 2.5 và 2.6 luôn giữ tỷ lệ khung hình của khung đầu trong
  `image-to-video`, nên hãy bỏ `--aspect-ratio` ở lệnh này. Để sửa hoặc kéo dài
  video tham chiếu bằng hai dòng này, truyền `--aspect-ratio adaptive` (và
  `--duration -1` khi sửa), nếu không BytePlus sẽ báo task thất bại.
- Giá trong bảng là giá niêm yết. BytePlus giảm 20% cho Seedance 2.6 Flash đến
  2027-01-14 (người dùng cá nhân) hoặc 2027-01-31 (doanh nghiệp); `--estimate`
  không trừ khoản này. Video tham chiếu có đơn giá token khác và mức phí tối
  thiểu, nên `reference-to-video` vẫn là `unknown`.

Các tên mà multix bản cũ dùng (`seedance-2.0`, `seedance-2.0-fast`,
`seedance-2.0-pro`) không phải model ID của BytePlus: multix vẫn nhận, in cảnh
báo và gửi ID đã được tài liệu hoá thay thế (`-pro` thành `dreamina-seedance-2-0-260128`, vì
BytePlus không có Seedance 2.0 Pro).

Số tham chiếu mà `reference-to-video` nhận tuỳ theo model (xem bảng; ID khác
dùng giới hạn của Seedance 2.0). Hãy nói trong prompt mỗi tham
chiếu dùng để làm gì: BytePlus đánh số theo thứ tự truyền vào (`Image 1`,
`Video 1`, `Audio 1`). multix gửi vai trò duy nhất mà BytePlus có cho từng loại
(`reference_image`, `reference_video`, `reference_audio`); nhãn `path:role` khác
bị bỏ kèm cảnh báo. URL `https://` dùng nguyên như bạn gõ; dấu hai chấm trong
đường dẫn file thì escape bằng `\:`.

Mặc định các thiết lập được nối vào prompt (`--rs 1080p --dur 8`), nơi BytePlus
có thể bỏ qua giá trị nó không nhận. Với
`BYTEPLUS_VIDEO_PARAMS_MODE=structured`, chúng được gửi thành field của request
(`resolution`, `ratio`, `duration`, `seed`, `camera_fixed`) và BytePlus kiểm tra
chặt. BytePlus chỉ ghi `camera_fixed` cho Seedance 1.0.

## 3D

```bash
multix byteplus 3d \
  --input-image ./front.png ./side.png \
  --prompt "Generate a 3D asset" --async
```

`generate-3d` (alias `3d`) nhận từ một đến năm ảnh tham chiếu local hoặc URL;
lệnh in task ID khi submit bất đồng bộ.

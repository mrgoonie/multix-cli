---
title: WaveSpeedAI 3D
description: Tạo mô hình 3D bằng Seed3D 2.0, Tripo H3.1, Hunyuan3D Rapid và Meshy.
---

WaveSpeedAI là nhà cung cấp API tạo 3D bất đồng bộ, có Seed3D 2.0 độc lập với Atlas Cloud.

## Thiết lập

Thêm `WAVESPEED_API_KEY` vào shell hoặc `~/.multix/.env`, sau đó chạy `multix check`. Lấy khóa tại [WaveSpeedAI](https://wavespeed.ai/accesskey).

## Tạo 3D từ ảnh

```sh
multix wavespeed 3d --ref ./object.png --model bytedance/seed3d-2.0/image-to-3d
multix wavespeed 3d --ref ./object.png --model tripo3d/h3.1/image-to-3d
multix wavespeed 3d --ref ./object.png --model wavespeed-ai/hunyuan-3d-v3.1/image-to-3d-rapid
multix wavespeed 3d --ref ./front.png --ref ./left.png --model tripo3d/h3.1/multiview-to-3d
multix wavespeed 3d --ref ./object.png --model meshy/v7.1/image-to-3d
```

Meshy multi-image chấp nhận 1–4 ảnh; Tripo multiview yêu cầu 2–4 ảnh (ảnh mặt trước ở vị trí đầu tiên). Xem danh sách: `multix wavespeed models`.

## Tạo 3D từ mô tả

```sh
multix wavespeed 3d "a wooden chest" --model tripo3d/h3.1/text-to-3d
```

## Chế độ bất đồng bộ và tải kết quả

```sh
multix wavespeed 3d --ref ./object.png --detach
multix wavespeed status PREDICTION_ID --wait
```

Không tự động gọi lại POST khi không biết tác vụ đã được nhận hay chưa, để tránh bị tính tiền hai lần. Có thể tiếp tục truy vấn bằng `status`.

## Tùy chọn

| Cờ | Dùng với | Ý nghĩa |
|---|---|---|
| `-m, --model <id>` | `3d` | ID preset. Mặc định: Seed3D 2.0 khi có `--ref`, Tripo H3.1 text-to-3D khi không có |
| `--ref <path\|url>` | `3d` | Ảnh tham chiếu; lặp lại cho model nhiều góc nhìn. Tệp cục bộ được tải lên trước |
| `--input <json\|@file>` | `3d`, `run` | Trường bổ sung của model, gửi nguyên văn |
| `--file <field=path>` | `run` | Tải tệp cục bộ vào một trường; `field[]=path` nối vào mảng |
| `--detach` | `3d`, `run` | In ID prediction đã được nhận rồi thoát |
| `--no-download` | `3d`, `run`, `status` | In JSON prediction gốc thay vì lưu tệp |
| `--output <file>` / `--output-dir <dir>` | `3d`, `run`, `status` | Nơi lưu; `--output` chỉ dùng khi có đúng một tệp kết quả |
| `--wait-timeout <ms>` | `3d`, `run`, `status` | Giới hạn thời gian polling (mặc định 900000); phải là số nguyên dương |

Hình dạng input được kiểm tra trước mọi lần tải lên hay request tính phí: model ảnh nhận một
`--ref` và không nhận prompt, model văn bản nhận prompt và không nhận `--ref`.
`enable_base64_output` bị từ chối trừ khi có `--no-download`, vì output base64 không để lại
tệp nào để tải sau khi lần chạy đã bị tính tiền.

Tệp cục bộ được tải lên qua URL lưu trữ có chữ ký; URL đó không bao giờ nhận API key của WaveSpeedAI.

## Tải lên và chạy model bất kỳ

```sh
multix wavespeed upload ./object.png        # in ra {"url": ...}
multix wavespeed run tripo3d/h3.1/image-to-3d --input '{"image":"https://example.com/a.png","texture_quality":"detailed"}'
```

## Các model qua fal.ai

```sh
multix fal 3d --ref ./object.png --model hitem3d/hi3d/v3.0/image-to-3d --input '{"resolution":"2048quality"}'
multix fal 3d --ref ./object.png --model hitem3d/hi3d/image-to-3d --input '{"model":"hitem3dv2.1","resolution":"1536pro"}'
multix fal 3d --ref ./object.png --model fal-ai/hunyuan-3d/v3.1/pro/image-to-3d
multix fal 3d --ref ./object.png --model meshy/v7.1/image-to-3d
```

Tùy chọn nâng cao dùng JSON trong `--input` theo schema của từng model. Giá niêm yết theo đơn vị có thể khác chi phí hoàn thành thực tế.

**Tài liệu:** [WaveSpeed API upload](https://wavespeed.ai/docs/upload-files-api), [API polling](https://wavespeed.ai/docs/get-result), [fal Hi3D](https://fal.ai/models/hitem3d/hi3d/v3.0/image-to-3d/api).

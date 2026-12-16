---
title: WaveSpeedAI 3D
description: Tạo mô hình 3D bằng Seed3D 2.0, Tripo H3.1, Hunyuan3D Rapid và Meshy.
---

WaveSpeedAI là nhà cung cấp API tạo 3D bất đồng bộ bằng một API key, có Seed3D 2.0 độc lập với Atlas Cloud. Nhà cung cấp này cũng nhận ID endpoint bất kỳ qua `wavespeed run`.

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

Với các trường nâng cao, dùng JSON khớp với schema model của từng nhà cung cấp:

```sh
multix wavespeed 3d --ref ./object.png --model bytedance/seed3d-2.0/image-to-3d --input '{"subdivision_level":"high"}'
multix wavespeed run bytedance/seed3d-2.0/image-to-3d --file image=./object.png --input '{"subdivision_level":"medium"}'
```

## Tạo 3D từ mô tả

```sh
multix wavespeed 3d "a wooden chest" --model tripo3d/h3.1/text-to-3d
```

## Chế độ bất đồng bộ và tải kết quả

```sh
multix wavespeed 3d --ref ./object.png --detach
multix wavespeed status PREDICTION_ID --wait
multix wavespeed status PREDICTION_ID --no-download
```

Không tự động gọi lại POST khi không biết tác vụ đã được nhận hay chưa, vì tác vụ có thể đã chạy và đã bị tính tiền. Các request GET trạng thái có thể được thử lại; tiếp tục truy vấn bằng `status`. URL tải lên do API trả về là thông tin xác thực ngắn hạn, chỉ dùng để tải trực tiếp lên và không bao giờ nhận API key của WaveSpeedAI.

Giá trên trang model chưa chắc là chi phí bị tính cuối cùng. Đừng giả định đơn giá trong catalog bằng chi phí của một lần tạo. WaveSpeedAI không báo chi phí của một prediction (API kết quả không có trường chi phí), nên JSON in ra sau khi tải không có giá; hãy xem mục thanh toán trong tài khoản WaveSpeedAI.

Kết quả là tệp GLB. Tripo H3.1 trả về FBX khi bạn truyền `--input '{"quad":true}'`. Tệp tải về được đặt tên `wavespeed-<predictionId>-<n>.<ext>` theo ID prediction đã gửi hoặc đã truyền cho `status`.

## Tùy chọn

| Cờ | Dùng với | Ý nghĩa |
|---|---|---|
| `-m, --model <id>` | `3d` | ID preset. Mặc định: Seed3D 2.0 khi có `--ref`, Tripo H3.1 text-to-3D khi không có |
| `--ref <path\|url>` | `3d` | Ảnh tham chiếu; lặp lại cho model nhiều góc nhìn. Tệp cục bộ được tải lên trước |
| `--input <json\|@file>` | `3d`, `run` | Trường bổ sung của model, gửi nguyên văn |
| `--file <field=path>` | `run` | Tải tệp cục bộ vào một trường; `field[]=path` nối vào mảng |
| `--detach` | `3d`, `run` | In ID prediction đã được nhận rồi thoát |
| `--no-download` | `3d`, `run`, `status` | In JSON prediction gốc thay vì lưu tệp |
| `--output <file>` / `--output-dir <dir>` | `3d`, `run`, `status` | Nơi lưu. Khi có nhiều tệp kết quả, `--output` nhận tệp mesh (nếu không có thì tệp đầu tiên), các tệp còn lại lưu vào thư mục output. Tệp có URL không có đuôi được đặt tên theo Content-Type, nếu không có thì `.bin` |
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

Client fal hiện có thêm lệnh 3D có kiểu:

```sh
multix fal 3d --ref ./object.png --model hitem3d/hi3d/v3.0/image-to-3d --input '{"resolution":"2048quality"}'
multix fal 3d --ref ./object.png --model hitem3d/hi3d/image-to-3d --input '{"model":"hitem3dv2.1","resolution":"1536pro"}'
multix fal 3d --ref ./object.png --model fal-ai/hunyuan-3d/v3.1/pro/image-to-3d
multix fal 3d --ref ./object.png --model meshy/v7.1/image-to-3d
multix fal 3d --ref ./front.png --ref ./side.png --model tripo3d/h3.1/multiview-to-3d
```

Job fal hỗ trợ `--detach` và tiếp tục theo receipt bằng `multix fal result/status` sẵn có. Schema và mức giá của từng nhà cung cấp khác nhau.

**Tài liệu:** [WaveSpeed API upload](https://wavespeed.ai/docs/upload-files-api), [API polling](https://wavespeed.ai/docs/get-result), [model Seed3D](https://wavespeed.ai/models/bytedance/seed3d-2.0/image-to-3d), [fal Hi3D](https://fal.ai/models/hitem3d/hi3d/v3.0/image-to-3d/api).

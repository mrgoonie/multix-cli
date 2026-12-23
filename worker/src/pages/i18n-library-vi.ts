/** Vietnamese strings of the media library tab; same entries as i18n-library-en.ts. */

import type { LibraryMessages } from "./i18n-library-en.js";

export const LIBRARY_VI: LibraryMessages = {
  title: "Thư viện media",
  lede: "File do các lệnh multix của bạn tạo và file bạn thêm vào. Chọn tên để mở file. File vẫn nằm trong bucket của bạn.",
  filters: "Bộ lọc",
  search: "Tên file",
  kind: "Loại",
  source: "Nguồn",
  any: "Tất cả",
  kinds: {
    image: "Ảnh",
    video: "Video",
    audio: "Âm thanh",
    document: "Tài liệu",
    model: "Mô hình 3D",
    other: "Khác",
  },
  sources: {
    generated: "Tạo tại đây",
    synced: "Đồng bộ từ máy tính",
    uploaded: "Tải lên",
  },
  files: "File",
  columns: {
    name: "File",
    kind: "Loại",
    size: "Dung lượng",
    added: "Tạo lúc (UTC)",
    from: "Tạo bởi",
  },
  disconnected: "ở bucket khác; kết nối lại bucket đó để mở file này",
  missing: "đã bị xóa khỏi bucket",
  empty: "Chưa có file nào. File sẽ tự xuất hiện sau job đầu tiên, hoặc thêm một file ở dưới.",
  noMatch: "Không có file nào khớp bộ lọc.",
  pending: (jobs) => `File của ${jobs} job gần đây vẫn đang được thêm.`,
  noStorage: "Hãy kết nối một bucket trong Cài đặt trước: file của bạn được lưu ở đó.",
  add: "Thêm file",
  addHelp: (max) =>
    `Tối đa ${max} tại đây. Với file lớn hơn hoặc nhiều file cùng lúc, hãy dùng lệnh multix library.`,
  choose: "File",
  upload: "Thêm vào thư viện",
  problems: {
    bad_request: "Chưa thực hiện được. Kiểm tra lại file hoặc bộ lọc rồi thử lại.",
    not_found: "File này không có trong thư viện của bạn.",
    storage_not_configured:
      "Hãy kết nối một bucket trong Cài đặt trước: file của bạn được lưu ở đó.",
    storage_disconnected:
      "File này nằm ở bucket không còn được kết nối. Hãy kết nối lại trong Cài đặt.",
    file_missing: "Bucket không còn file này.",
    upload_too_large: "File quá lớn để thêm tại đây. Không có gì được lưu.",
    upload_incomplete: "File chưa tới đầy đủ. Hãy thử lại.",
    content_mismatch: "File tới không nguyên vẹn nên không được thêm. Hãy thử lại.",
    upload_expired: "Lần tải lên này mất quá nhiều thời gian. Hãy thử lại.",
    busy: "Đang có quá nhiều lần tải lên. Chờ một lát rồi thử lại.",
    storage_error: "Bucket của bạn không trả lời. Hãy thử lại, hoặc kiểm tra trong Cài đặt.",
    unavailable: "Thư viện media đang tắt trên server này.",
  },
};

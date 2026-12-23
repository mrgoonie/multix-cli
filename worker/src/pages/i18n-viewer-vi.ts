/** Vietnamese texts of the full-screen viewer; same entries as i18n-viewer-en.ts. */

import type { ViewerMessages } from "./i18n-viewer-en.js";

export const VIEWER_VI: ViewerMessages = {
  view: "Xem toàn màn hình",
  close: "Đóng",
  download: "Tải về",
  downloadName: "Tải về {name}",
  loading: "Đang tải\u2026",
  loadingPart: "Đang tải\u2026 {n}%",
  again: "Thử lại",
  unsupported: "Loại file này không xem trước được. Hãy tải về để mở.",
  problems: {
    gone: "Bucket không còn file này.",
    broken:
      "Không hiện được file này. File có thể bị hỏng hoặc dùng định dạng trình duyệt của bạn không hỗ trợ. Hãy tải về để mở.",
    password: "File PDF này có mật khẩu. Hãy tải về để mở.",
    signedOut: "Bạn đã đăng xuất. Tải lại trang để đăng nhập.",
    offline: "Chưa tải được file. Kiểm tra kết nối rồi thử lại.",
  },
  zoomIn: "Phóng to",
  zoomOut: "Thu nhỏ",
  fit: "Vừa khung",
  actual: "Kích thước thật",
  pictureKeys:
    "Kéo hoặc dùng phím mũi tên để di chuyển. Cuộn, chụm hai ngón hoặc dùng + và \u2212 để phóng to, thu nhỏ.",
  compare: "So sánh",
  compareHelp: "Hai ảnh phóng to và di chuyển cùng nhau.",
  play: "Phát",
  pause: "Tạm dừng",
  loop: "Lặp lại",
  mute: "Tắt tiếng",
  position: "Vị trí",
  timeOf: "{now} / {total}",
  frameBack: "Khung hình trước",
  frameNext: "Khung hình sau",
  videoKeys:
    "Phím tắt: K phát hoặc dừng, dấu phẩy và dấu chấm để lùi hoặc tới một khung hình, L lặp lại, M tắt tiếng.",
  audioKeys: "Phím tắt: K phát hoặc dừng, L lặp lại.",
  readingWave: "Đang đọc dạng sóng\u2026",
  noWave: "File này không có dạng sóng, nhưng bạn vẫn phát được.",
  pageOf: "Trang {n} / {m}",
  pageBack: "Trang trước",
  pageNext: "Trang sau",
  pageFailed: "Không hiện được trang này.",
  modelKeys:
    "Kéo hoặc dùng phím mũi tên để xoay. Cuộn, chụm hai ngón hoặc dùng + và \u2212 để phóng to, thu nhỏ.",
  turnLeft: "Xoay trái",
  turnRight: "Xoay phải",
  triangles: "{n} tam giác",
  onlyBeginning: "Chỉ hiện 1 MB đầu tiên. Hãy tải file về để xem hết.",
  emptyFile: "File này trống.",
};

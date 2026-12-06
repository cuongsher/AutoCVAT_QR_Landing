# AutoCVAT QR Landing — Team A-005

Landing page giới thiệu AutoCVAT kèm **mã QR dẫn tới**
https://github.com/basduy05/tool_auto_labeling_cvat.git — mã QR có thể **bật/tắt** và **giới hạn số người quét**.

## Chạy

Nhấp đúp `Start_Landing.bat` (lần đầu tự tạo `venv` và cài `segno`), hoặc:

```
venv\Scripts\python run_local.py --port 8787
```

Cửa sổ server in ra:

- **Landing page**: `http://<IP-LAN>:8787/`
- **Trang quản lý**: `http://<IP-LAN>:8787/admin` — lần đầu mở sẽ yêu cầu **tạo admin key**.

## Deploy lên Vercel

1. Import repo này vào Vercel (Framework Preset: **Other**, không cần build command).
2. Vào tab **Storage** của project → tạo **Upstash Redis** (Marketplace, gói free) và connect vào project.
   Vercel tự thêm biến `KV_REST_API_URL`, `KV_REST_API_TOKEN` — server dùng Redis để lưu trạng thái
   (ổ đĩa serverless không lưu được file lâu dài).
3. Redeploy, rồi mở ngay `https://<domain>/admin` để **tạo admin key** (người mở đầu tiên sẽ tạo được key).
   Hoặc đặt biến môi trường `ADMIN_KEY` trong Vercel để cố định key.

## Cách hoạt động

Mã QR **không** chứa link GitHub trực tiếp (nếu vậy thì không thể khoá). QR chứa `http://<server>/s/<mã>`.
Khi quét, server kiểm tra:

| Trạng thái | Kết quả quét |
|---|---|
| Đang mở, còn lượt | Chuyển thẳng (302) tới GitHub |
| Đã tắt | Trang "Mã QR đang tạm đóng" |
| Hết lượt | Trang "Đã hết lượt quét" |
| Mã cũ (sau khi đổi mã) | Trang "Mã QR không còn hiệu lực" |

Trang quản lý cho phép: bật/tắt QR, đặt giới hạn (0 = không giới hạn, nút +10/+50), chọn cách đếm
(**mỗi thiết bị 1 lượt** theo cookie, hoặc **mỗi lần quét 1 lượt**), đặt lại bộ đếm, đổi mã QR mới, tải QR dạng SVG để in, xem nhật ký quét.

## Lưu ý

- Điện thoại phải truy cập được server: cùng mạng Wi-Fi với máy chạy server (mở port 8787 trên Windows Firewall nếu cần).
- Để quét từ bất kỳ đâu, đưa server ra Internet (ngrok, Cloudflare Tunnel, VPS…) rồi chạy với
  `--base https://ten-mien-cua-ban` (hoặc biến môi trường `PUBLIC_BASE_URL`) để QR chứa đúng địa chỉ công khai.
- "Mỗi thiết bị 1 lượt" dựa trên cookie: xoá cookie / tab ẩn danh sẽ tính là người mới.
- Nếu đổi `--base`, mã QR thay đổi theo — hãy in lại QR.

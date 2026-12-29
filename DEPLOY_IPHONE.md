# Kiến trúc bảo mật tách 2 Repo & Hướng dẫn cài trên iPhone

App đã được gia cố bảo mật theo mô hình **tách rời Code Public và Data Private** + **Self-host toàn bộ JS (`script-src 'self'`)**:

- **Repo giao diện (Public — chỉ chứa code, KHÔNG có dữ liệu cá nhân)**:
  - `https://github.com/xElHnaUtVNxGIT/hsk-flashcard`
  - Link PWA trên iPhone: `https://xelhnautvnxgit.github.io/hsk-flashcard/`
- **Repo dữ liệu (Private — chỉ mình bạn xem được)**:
  - `https://github.com/xElHnaUtVNxGIT/hsk-flashcard-data`
  - Chứa duy nhất 3 file cá nhân: `HSK 1 3.0.md`, `progress.json`, `progress.md`.
- **Cô lập quyền Token**: Fine-Grained PAT chỉ cấp quyền `Contents: Read & Write` cho riêng repo **Private** `hsk-flashcard-data` → kể cả lộ token cũng **không thể sửa code** trên GitHub Pages và không chạm được các repo khác.

---

## Cách thiết lập 1 lần (mất ~1 phút)

1. **Tạo Fine-Grained Token riêng cho repo dữ liệu `hsk-flashcard-data`**:
   - Mở `https://github.com/settings/personal-access-tokens/new`
   - **Repository access**: chọn **Only select repositories** → chọn **`hsk-flashcard-data`** *(KHÔNG chọn `hsk-flashcard`!)*
   - **Permissions**: bấm **`+ Add permissions`** → tick **`Contents`** → chọn **`Read and write`**
   - Bấm **Generate token** và copy mã `github_pat_...`

2. **Trên iPhone (Safari)**:
   - Mở `https://xelhnautvnxgit.github.io/hsk-flashcard/` → bấm **Chia sẻ (Share) → Thêm vào MH chính**.
   - Mở icon **HSK 1 3.0** → bấm **`☁ Đồng bộ`** (hoặc nút **`☁ Kết nối Private Repo`**):
     - **Repo**: `xElHnaUtVNxGIT/hsk-flashcard-data`
     - **Branch**: `main`
     - **Token**: dán mã `github_pat_...` vừa tạo
   - Bấm **`☁ Đồng bộ ngay`**.

3. **Trên PC**:
   - Chạy `start.bat` → bấm **`☁ Đồng bộ`** (Repo `xElHnaUtVNxGIT/hsk-flashcard-data` đã điền sẵn) → dán cùng Token → bấm **`☁ Đồng bộ ngay`**.

/*******************************************************
 * business.js — Toàn bộ nghiệp vụ: chấm công, báo ca, kho, giao ca, lương
 *
 * Chuyển gần như nguyên vẹn từ bản Apps Script. Chạy đồng bộ trên bản sao
 * dữ liệu đã nạp sẵn trong bộ nhớ, nên không có await nào ở đây cả.
 *******************************************************/

import {
  SHEETS, readAll_, appendObj_, appendMany_, patchRow_, writeRow_, deleteRow_, findBy_,
  num_, bool_, dstr_, tstr_, pad2_, uid_,
  today_, nowTime_, nowStamp_, thangHienTai_, ngayLech_, dinhDangNgay_, now_,
  phutTuChuoi_, khoangThang_, trongKhoang_, khoangCach_,
  getCfg_, getCfgNum_, getCfgBool_, setCfgNhieu_, ghiNhatKy_
} from './core.js';
import {
  taoNhanVien_, taoHashPin_, hoSoCongKhai_, laQuanLy_, batBuocQuanLy_,
  cauHinhChoClient_, doiPin_
} from './auth.js';
import { read as xlsxDoc_, utils as xlsxUtils_ } from 'xlsx';

/* Apps Script có LockService, môi trường serverless thì không. Việc thêm dòng
   qua Sheets API vốn đã nguyên tử, còn sửa/xoá theo chỉ số dòng chỉ do quản lý
   thực hiện nên xác suất giẫm chân nhau gần như không có với quy mô một quán. */
function withLock_(fn) { return fn(); }

/* ================= Tra cứu chung ================= */

export function mapNhanVien_() {
  const m = {};
  readAll_(SHEETS.NHANVIEN).forEach(r => { m[String(r.maNV).trim().toUpperCase()] = r; });
  return m;
}

export function mapCa_() {
  const m = {};
  readAll_(SHEETS.CA).forEach(r => {
    const bd = phutTuChuoi_(tstr_(r.gioBatDau));
    let kt = phutTuChuoi_(tstr_(r.gioKetThuc));
    if (kt >= 0 && bd >= 0 && kt <= bd) kt += 1440;      // ca qua đêm
    m[String(r.maCa).trim().toUpperCase()] = {
      maCa: String(r.maCa).trim().toUpperCase(),
      tenCa: r.tenCa,
      gioBatDau: tstr_(r.gioBatDau),
      gioKetThuc: tstr_(r.gioKetThuc),
      phutBatDau: bd,
      phutKetThuc: kt,
      soPhutNghi: num_(r.soPhutNghi),
      trangThai: String(r.trangThai || 'HoatDong').trim(),
      _row: r._row
    };
  });
  return m;
}

function lamTron_(phut) {
  const b = getCfgNum_('lamTronPhut', 0);
  if (!b || b <= 1) return Math.round(phut);
  return Math.round(phut / b) * b;
}

/** Chênh lệch phút, chuẩn hoá về [-720, 720) để xử lý ca qua đêm. */
export function lechPhut_(thucTe, moc) {
  let d = thucTe - moc;
  while (d < -720) d += 1440;
  while (d >= 720) d -= 1440;
  return d;
}

/* ================= CHẤM CÔNG ================= */

export function banGhiDangMo_(maNV, rows) {
  const ds = rows || readAll_(SHEETS.CHAMCONG);
  const homNay = today_();
  const homQua = ngayLech_(-1);
  const ma = String(maNV).trim().toUpperCase();
  let kq = null;
  ds.forEach(r => {
    if (String(r.maNV).trim().toUpperCase() !== ma) return;
    if (String(r.trangThai).trim() !== 'DangLam') return;
    const ngay = dstr_(r.ngay);
    if (ngay === homNay || ngay === homQua) {
      if (!kq || ngay + tstr_(r.gioVao) > dstr_(kq.ngay) + tstr_(kq.gioVao)) kq = r;
    }
  });
  return kq;
}

function kiemTraViTri_(lat, lng, opts) {
  opts = opts || {};
  const batBuoc = getCfgBool_('batBuocViTri', true);
  const banKinh = getCfgNum_('banKinhChamCong', 0);
  const latQ = getCfg_('latQuan', ''), lngQ = getCfg_('lngQuan', '');

  const coToaDoQuan = latQ !== '' && lngQ !== '';
  const coToaDoNV = lat !== undefined && lat !== null && lat !== '' &&
                    lng !== undefined && lng !== null && lng !== '';

  if (!coToaDoNV) {
    if ((batBuoc || opts.batBuocNeuCoVung) && coToaDoQuan && banKinh > 0) {
      if (opts.batBuocNeuCoVung) {
        throw new Error('Không xác định được vị trí GPS nên không thể chấm công ra. Báo quản lý xử lý giúp.');
      }
      throw new Error('Không lấy được vị trí. Bật GPS / cho phép truy cập vị trí rồi thử lại.');
    }
    return { viTri: '', khoangCach: '', ngoaiVung: false };
  }

  const viTri = num_(lat).toFixed(6) + ',' + num_(lng).toFixed(6);
  if (!coToaDoQuan || banKinh <= 0) return { viTri, khoangCach: '', ngoaiVung: false };

  const d = khoangCach_(num_(lat), num_(lng), num_(latQ), num_(lngQ));
  const ngoai = d > banKinh;
  if (ngoai && (opts.chanNgoaiVung || getCfgBool_('chanNgoaiVung', false))) {
    if (opts.loiNgoaiVung) throw new Error(opts.loiNgoaiVung + ' Báo quản lý xử lý giúp.');
    throw new Error('Bạn đang cách quán ' + d + 'm (cho phép ' + banKinh + 'm). Đến quán rồi chấm công nhé.');
  }
  return { viTri, khoangCach: d, ngoaiVung: ngoai };
}

function lichDaDuyet_(maNV, ngay) {
  const ma = String(maNV).trim().toUpperCase();
  return readAll_(SHEETS.LICH).filter(r =>
    String(r.maNV).trim().toUpperCase() === ma &&
    dstr_(r.ngay) === ngay &&
    ['DaDuyet', 'DuocXep'].includes(String(r.trangThai).trim())
  );
}

export function ccTrangThai_(nv) {
  const rows = readAll_(SHEETS.CHAMCONG);
  const dsCa = mapCa_();
  const homNay = today_();
  const mo = banGhiDangMo_(nv.maNV, rows);

  const hienTai = mo ? {
    id: mo.id,
    ngay: dstr_(mo.ngay),
    maCa: String(mo.maCa || ''),
    tenCa: dsCa[String(mo.maCa).toUpperCase()]?.tenCa || '',
    gioVao: tstr_(mo.gioVao),
    ngoaiVung: bool_(mo.ngoaiVung)
  } : null;

  const lich = lichDaDuyet_(nv.maNV, homNay).map(r => {
    const c = dsCa[String(r.maCa).toUpperCase()];
    return {
      maCa: String(r.maCa), tenCa: c ? c.tenCa : String(r.maCa),
      gioBatDau: c ? c.gioBatDau : '', gioKetThuc: c ? c.gioKetThuc : ''
    };
  });

  const ma = String(nv.maNV).trim().toUpperCase();
  const daLamHomNay = rows
    .filter(r => String(r.maNV).trim().toUpperCase() === ma &&
                 dstr_(r.ngay) === homNay &&
                 String(r.trangThai).trim() === 'HoanThanh')
    .map(r => ({
      maCa: String(r.maCa || ''), gioVao: tstr_(r.gioVao), gioRa: tstr_(r.gioRa),
      soPhutLam: num_(r.soPhutLam)
    }));

  const k = khoangThang_(thangHienTai_());
  let phut = 0, soCa = 0;
  rows.forEach(r => {
    if (String(r.maNV).trim().toUpperCase() !== ma) return;
    if (String(r.trangThai).trim() !== 'HoanThanh') return;
    if (!trongKhoang_(r.ngay, k.tu, k.den)) return;
    phut += num_(r.soPhutLam); soCa++;
  });

  return {
    serverTime: nowStamp_(),
    homNay,
    dangLam: !!mo,
    hienTai,
    caHomNay: lich,
    daLamHomNay,
    dsCa: Object.values(dsCa)
      .filter(c => c.trangThai === 'HoatDong')
      .map(c => ({ maCa: c.maCa, tenCa: c.tenCa, gioBatDau: c.gioBatDau, gioKetThuc: c.gioKetThuc })),
    thongKeThang: {
      thang: k.thang, tongPhut: phut, tongGio: Math.round(phut / 6) / 10,
      soCa
    }
  };
}

export function ccVao_(nv, p) {
  return withLock_(() => {
    const rows = readAll_(SHEETS.CHAMCONG);
    if (banGhiDangMo_(nv.maNV, rows)) {
      throw new Error('Bạn đang trong ca. Hãy chấm công RA trước đã.');
    }

    const homNay = today_();
    const gio = nowTime_();
    const phutHienTai = phutTuChuoi_(gio);
    const dsCa = mapCa_();

    let maCa = String(p.maCa || '').trim().toUpperCase();
    const lich = lichDaDuyet_(nv.maNV, homNay);

    if (!maCa) {
      if (lich.length === 1) {
        maCa = String(lich[0].maCa).trim().toUpperCase();
      } else {
        let best = null, bestD = 99999;
        Object.values(dsCa).forEach(c => {
          if (c.trangThai !== 'HoatDong') return;
          const d = Math.abs(lechPhut_(phutHienTai, c.phutBatDau));
          if (d < bestD) { bestD = d; best = c.maCa; }
        });
        maCa = best || '';
      }
    }
    const ca = dsCa[maCa];
    if (!ca) throw new Error('Chưa chọn ca làm việc.');

    const ma = String(nv.maNV).trim().toUpperCase();
    const trung = rows.some(r =>
      String(r.maNV).trim().toUpperCase() === ma &&
      dstr_(r.ngay) === homNay &&
      String(r.maCa).trim().toUpperCase() === maCa &&
      String(r.trangThai).trim() === 'HoanThanh');
    if (trung) throw new Error('Hôm nay bạn đã hoàn thành ' + ca.tenCa + ' rồi.');

    const vt = kiemTraViTri_(p.lat, p.lng);
    const ngoaiLich = !lich.some(r => String(r.maCa).trim().toUpperCase() === maCa);

    appendObj_(SHEETS.CHAMCONG, {
      id: uid_('CC'),
      maNV: nv.maNV, hoTen: nv.hoTen,
      ngay: homNay, maCa,
      gioVao: gio, gioRa: '',
      soPhutLam: '', soPhutVeSom: '',
      trangThai: 'DangLam',
      viTriVao: vt.viTri, khoangCachVao: vt.khoangCach,
      viTriRa: '', khoangCachRa: '',
      ngoaiVung: vt.ngoaiVung ? 'TRUE' : 'FALSE',
      ngoaiLich: ngoaiLich ? 'TRUE' : 'FALSE',
      anhVao: '', anhRa: '',
      ghiChu: String(p.ghiChu || ''), nguoiSua: '', thoiGianSua: ''
    });
    ghiNhatKy_(nv, 'ChamCongVao', maCa + ' lúc ' + gio);

    return {
      thongBao: 'Đã chấm công vào ' + ca.tenCa + ' lúc ' + gio,
      trangThai: ccTrangThai_(nv)
    };
  });
}

export function ccRa_(nv, p) {
  return withLock_(() => {
    const rows = readAll_(SHEETS.CHAMCONG);
    const mo = banGhiDangMo_(nv.maNV, rows);
    if (!mo) throw new Error('Bạn chưa chấm công vào.');

    const dsCa = mapCa_();
    const ca = dsCa[String(mo.maCa).trim().toUpperCase()];
    const gioRa = nowTime_();
    const phutRa = phutTuChuoi_(gioRa);
    const phutVao = phutTuChuoi_(tstr_(mo.gioVao));

    let lam = phutRa - phutVao;
    if (dstr_(mo.ngay) !== today_() || lam < 0) lam += 1440;
    if (lam <= 0) throw new Error('Thời gian làm không hợp lệ. Báo quản lý sửa giúp.');
    if (lam > 1080) throw new Error('Ca vượt 18 tiếng — có vẻ bạn quên chấm ra hôm trước. Báo quản lý xử lý.');

    const phutLam = lamTron_(Math.max(0, lam - (ca ? ca.soPhutNghi : 0)));
    const veSom = ca ? Math.max(0, lechPhut_(ca.phutKetThuc % 1440, phutRa)) : 0;
    const vt = kiemTraViTri_(p.lat, p.lng, {
      batBuocNeuCoVung: true,
      chanNgoaiVung: true,
      loiNgoaiVung: 'Bạn đang cách quán ' + khoangCach_(num_(p.lat), num_(p.lng),
        num_(getCfg_('latQuan', 0)), num_(getCfg_('lngQuan', 0))) + 'm, ngoài bán kính cho phép. Không thể chấm công ra.'
    });

    patchRow_(SHEETS.CHAMCONG, mo._row, {
      gioRa,
      soPhutLam: phutLam,
      soPhutVeSom: veSom,
      trangThai: 'HoanThanh',
      viTriRa: vt.viTri,
      khoangCachRa: vt.khoangCach,
      ngoaiVung: (bool_(mo.ngoaiVung) || vt.ngoaiVung) ? 'TRUE' : 'FALSE',
      ghiChu: [String(mo.ghiChu || ''), String(p.ghiChu || '')].filter(Boolean).join(' | ')
    });
    ghiNhatKy_(nv, 'ChamCongRa', mo.maCa + ' lúc ' + gioRa + ' — ' + phutLam + ' phút');

    const gio = Math.floor(phutLam / 60), ph = phutLam % 60;
    return {
      thongBao: 'Đã chấm công ra lúc ' + gioRa + '. Ca này bạn làm ' +
                (gio ? gio + ' giờ ' : '') + ph + ' phút.' +
                (veSom > 5 ? ' (về sớm ' + veSom + ' phút)' : ''),
      trangThai: ccTrangThai_(nv)
    };
  });
}

export function ccLichSu_(nv, p) {
  const k = p.thang ? khoangThang_(p.thang) : { tu: p.tuNgay || '', den: p.denNgay || '' };
  const ma = String(nv.maNV).trim().toUpperCase();
  const dsCa = mapCa_();

  const ds = readAll_(SHEETS.CHAMCONG)
    .filter(r => String(r.maNV).trim().toUpperCase() === ma && trongKhoang_(r.ngay, k.tu, k.den))
    .map(r => {
      const c = dsCa[String(r.maCa).trim().toUpperCase()];
      return {
        id: r.id, ngay: dstr_(r.ngay), maCa: String(r.maCa || ''),
        tenCa: c ? c.tenCa : String(r.maCa || ''),
        gioVao: tstr_(r.gioVao), gioRa: tstr_(r.gioRa),
        soPhutLam: num_(r.soPhutLam), soPhutVeSom: num_(r.soPhutVeSom),
        trangThai: String(r.trangThai || ''), ngoaiVung: bool_(r.ngoaiVung),
        ngoaiLich: bool_(r.ngoaiLich), ghiChu: String(r.ghiChu || ''),
        daSua: !!String(r.nguoiSua || '')
      };
    })
    .sort((a, b) => (b.ngay + b.gioVao).localeCompare(a.ngay + a.gioVao));

  return { tu: k.tu, den: k.den, danhSach: ds };
}

/* ================= BÁO CA / LỊCH LÀM VIỆC ================= */

export function caDanhSach_() {
  return Object.values(mapCa_())
    .filter(c => c.trangThai === 'HoatDong')
    .map(c => ({
      maCa: c.maCa, tenCa: c.tenCa, gioBatDau: c.gioBatDau,
      gioKetThuc: c.gioKetThuc, soPhutNghi: c.soPhutNghi, trangThai: c.trangThai
    }));
}

export function caCuaToi_(nv, p) {
  const k = khoangThang_(p.thang);
  const ma = String(nv.maNV).trim().toUpperCase();
  const dsCa = mapCa_();

  const cc = {};
  readAll_(SHEETS.CHAMCONG).forEach(r => {
    if (String(r.maNV).trim().toUpperCase() !== ma) return;
    cc[dstr_(r.ngay) + '|' + String(r.maCa).trim().toUpperCase()] = String(r.trangThai).trim();
  });

  const ds = readAll_(SHEETS.LICH)
    .filter(r => String(r.maNV).trim().toUpperCase() === ma && trongKhoang_(r.ngay, k.tu, k.den))
    .map(r => {
      const maCa = String(r.maCa).trim().toUpperCase();
      const c = dsCa[maCa];
      const ngay = dstr_(r.ngay);
      return {
        id: r.id, ngay, maCa,
        tenCa: c ? c.tenCa : maCa,
        gioBatDau: c ? c.gioBatDau : '', gioKetThuc: c ? c.gioKetThuc : '',
        trangThai: String(r.trangThai || ''),
        ghiChuNV: String(r.ghiChuNV || ''), ghiChuQL: String(r.ghiChuQL || ''),
        tuXep: String(r.nguoiTao || '').toUpperCase() !== ma,
        daChamCong: cc[ngay + '|' + maCa] || ''
      };
    })
    .sort((a, b) => a.ngay.localeCompare(b.ngay) || a.gioBatDau.localeCompare(b.gioBatDau));

  return { thang: k.thang, tu: k.tu, den: k.den, danhSach: ds, dsCa: caDanhSach_() };
}

export function caBaoCa_(nv, p) {
  if (!getCfgBool_('choPhepTuDangKyCa', true)) {
    throw new Error('Quản lý đang tắt tính năng tự báo ca. Liên hệ quản lý để được xếp ca.');
  }
  const items = Array.isArray(p.items) ? p.items : [{ ngay: p.ngay, maCa: p.maCa, ghiChu: p.ghiChu }];
  if (!items.length) throw new Error('Chưa chọn ca nào.');

  const dsCa = mapCa_();
  const han = getCfgNum_('hanBaoCaTruoc', 1);
  const hanNgay = ngayLech_(han);

  return withLock_(() => {
    const ma = String(nv.maNV).trim().toUpperCase();
    const daCo = new Set();
    readAll_(SHEETS.LICH).forEach(r => {
      if (String(r.maNV).trim().toUpperCase() !== ma) return;
      if (['Huy', 'TuChoi'].includes(String(r.trangThai).trim())) return;
      daCo.add(dstr_(r.ngay) + '|' + String(r.maCa).trim().toUpperCase());
    });

    const them = [], boQua = [];
    items.forEach(it => {
      const ngay = dstr_(it.ngay);
      const maCa = String(it.maCa || '').trim().toUpperCase();
      if (!ngay || !maCa) return;
      if (!dsCa[maCa]) { boQua.push(ngay + ' ' + maCa + ' (ca không tồn tại)'); return; }
      if (ngay < hanNgay) {
        boQua.push(ngay + ' ' + dsCa[maCa].tenCa + ' (phải báo trước ' + han + ' ngày)');
        return;
      }
      if (daCo.has(ngay + '|' + maCa)) { boQua.push(ngay + ' ' + dsCa[maCa].tenCa + ' (đã báo rồi)'); return; }
      daCo.add(ngay + '|' + maCa);
      them.push({
        id: uid_('LC'), maNV: nv.maNV, hoTen: nv.hoTen,
        ngay, maCa, trangThai: 'ChoDuyet',
        ghiChuNV: String(it.ghiChu || p.ghiChu || ''), ghiChuQL: '',
        nguoiTao: nv.maNV, thoiGianTao: nowStamp_(), nguoiDuyet: '', thoiGianDuyet: ''
      });
    });

    if (!them.length) throw new Error('Không báo được ca nào.\n• ' + boQua.join('\n• '));
    appendMany_(SHEETS.LICH, them);
    ghiNhatKy_(nv, 'BaoCa', them.map(t => t.ngay + ' ' + t.maCa).join(', '));

    return {
      thongBao: 'Đã gửi ' + them.length + ' ca, chờ quản lý duyệt.' +
                (boQua.length ? '\nBỏ qua: ' + boQua.join('; ') : ''),
      soCa: them.length
    };
  });
}

export function caHuyBaoCa_(nv, p) {
  const r = findBy_(SHEETS.LICH, 'id', p.id);
  if (!r) throw new Error('Không tìm thấy ca này.');
  if (String(r.maNV).trim().toUpperCase() !== String(nv.maNV).trim().toUpperCase()) {
    throw new Error('Đây không phải ca của bạn.');
  }
  const tt = String(r.trangThai).trim();
  if (tt === 'Huy') throw new Error('Ca này đã huỷ rồi.');
  if ((tt === 'DaDuyet' || tt === 'DuocXep') && dstr_(r.ngay) <= today_()) {
    throw new Error('Ca đã duyệt và đến hạn — báo trực tiếp quản lý nhé.');
  }
  patchRow_(SHEETS.LICH, r._row, {
    trangThai: 'Huy',
    ghiChuNV: [String(r.ghiChuNV || ''), 'NV huỷ ' + nowStamp_()].filter(Boolean).join(' | ')
  });
  ghiNhatKy_(nv, 'HuyBaoCa', dstr_(r.ngay) + ' ' + r.maCa);
  return { thongBao: 'Đã huỷ ca ' + dstr_(r.ngay) + '.' };
}

/* ================= KIỂM KHO ================= */

export function khoDanhMuc_() {
  return readAll_(SHEETS.HANG)
    .filter(r => String(r.trangThai || 'HoatDong').trim() === 'HoatDong')
    .map(r => ({
      maHang: String(r.maHang).trim(), tenHang: String(r.tenHang || ''),
      donVi: String(r.donVi || ''), nhomHang: String(r.nhomHang || 'Khác'),
      tonDinhMuc: num_(r.tonDinhMuc), giaVon: num_(r.giaVon), giaBan: num_(r.giaBan)
    }));
}

const lam3_ = n => Math.round(n * 1000) / 1000;

/**
 * Mức báo "sắp hết" mặc định theo tên món, dùng khi món chưa đặt tồn định mức
 * riêng trong danh mục (tonDinhMuc = 0). Đặt định mức riêng thì luôn ưu tiên.
 * So khớp theo từ, có dấu (để "dứa" không nhầm với "dừa").
 */
const MUC_BAO_MAC_DINH_ = [
  { tu: ['dứa', 'cam', 'ổi'], muc: 1 },                    // hoa quả: còn 1 kg
  { tu: ['sữa đặc', 'sữa tươi', 'rich', "rich's", 'richs'], muc: 3 },   // còn 3 hộp
  { tu: ['đậu đỏ', 'hạt sen'], muc: 1 }                     // đồ hộp: còn 1 hộp
];
function coTu_(ten, tu) {
  const i = ten.indexOf(tu);
  if (i < 0) return false;
  const truoc = i === 0 ? ' ' : ten[i - 1], sau = ten[i + tu.length] || ' ';
  const laChu = c => /[\p{L}\p{N}]/u.test(c);
  return !laChu(truoc) && !laChu(sau);
}
export function mucBaoMacDinh_(tenHang) {
  const ten = String(tenHang || '').normalize('NFC').toLowerCase();
  const r = MUC_BAO_MAC_DINH_.find(x => x.tu.some(t => coTu_(ten, t)));
  return r ? r.muc : 0;
}
/** Mức báo sắp hết của một món: định mức riêng nếu có, không thì mức mặc định theo tên. */
export function mucBao_(h) {
  return num_(h.tonDinhMuc) > 0 ? num_(h.tonDinhMuc) : mucBaoMacDinh_(h.tenHang);
}
/** 'Het' | 'SapHet' | '' — còn đúng bằng mức báo là đã báo sắp hết. */
export function trangThaiTon_(ton, muc) {
  if (ton <= 0) return 'Het';
  if (muc > 0 && ton <= muc) return 'SapHet';
  return '';
}

/**
 * Tồn hiện tại của mỗi mặt hàng = số đếm của lần KIỂM KHO đã duyệt gần nhất
 * + nhập kho đã duyệt − xuất kho đã duyệt diễn ra SAU lần kiểm đó.
 * Chỉ phiếu đã được quản lý duyệt mới làm thay đổi tồn; phiếu nhập/xuất đang
 * chờ duyệt được cộng riêng vào choNhap/choXuat để hiển thị cho biết.
 */
/**
 * Thời điểm một phiếu nhập/xuất được tính vào kho: phiếu gửi đúng trong ngày thì
 * theo giờ gửi; phiếu ghi lùi về một ngày trước đó thì tính như xảy ra CUỐI ngày
 * đã chọn -> cộng vào tồn từ ngày đó trở đi, nhưng nếu sau ngày đó đã có lần kiểm
 * kho (số đếm thực tế) thì coi như đã nằm trong số đếm, không cộng lần 2.
 */
function mocNX_(r) {
  const ngay = dstr_(r.ngay), tg = String(r.thoiGian || '');
  return ngay && ngay !== tg.slice(0, 10) ? ngay + ' 23:59:59' : tg;
}

/** Giá vốn theo lần nhập đã duyệt gần nhất tại thời điểm đang xem/giao dịch.
 * Nếu chưa có lần nhập nào thì phía gọi sẽ dùng giá vốn trong danh mục. */
function giaNhapGanNhat_(denLuc) {
  const map = {};
  readAll_(SHEETS.NHAPXUAT).forEach(r => {
    if (String(r.loai).trim() !== 'Nhap' || String(r.trangThaiDuyet).trim() !== 'DaDuyet') return;
    const ma = String(r.maHang || '').trim();
    const gia = num_(r.donGia);
    const moc = mocNX_(r);
    if (!ma || gia <= 0 || (denLuc && moc >= denLuc)) return;
    if (!map[ma] || moc > map[ma].moc) map[ma] = { moc, gia };
  });
  return map;
}

/** denLuc (tuỳ chọn, 'yyyy-MM-dd HH:mm:ss'): tính tồn tại ngay TRƯỚC thời điểm đó. */
export function tonGanNhat_(denLuc) {
  const map = {};
  readAll_(SHEETS.KIEMKHO).forEach(r => {
    const tt = String(r.trangThaiDuyet || '').trim();
    if (tt && tt !== 'DaDuyet') return;
    const ma = String(r.maHang).trim();
    const stamp = String(r.thoiGian || '');
    if (denLuc && stamp >= denLuc) return;
    if (!map[ma] || stamp >= map[ma].moc) {
      map[ma] = { stamp, moc: stamp, thucTe: num_(r.thucTe), choNhap: 0, choXuat: 0 };
    }
  });

  readAll_(SHEETS.NHAPXUAT).forEach(r => {
    const ma = String(r.maHang).trim();
    const tt = String(r.trangThaiDuyet || '').trim();
    const sl = num_(r.soLuong);
    const xuat = String(r.loai).trim() === 'Xuat';
    const m = map[ma] || (map[ma] = { stamp: '', moc: '', thucTe: 0, choNhap: 0, choXuat: 0 });
    if (tt === 'ChoDuyet') {
      if (xuat) m.choXuat = lam3_(m.choXuat + sl); else m.choNhap = lam3_(m.choNhap + sl);
      return;
    }
    if (tt !== 'DaDuyet') return;
    const stamp = mocNX_(r);
    if (denLuc && stamp >= denLuc) return;
    if (m.moc && stamp < m.moc) return;       // đã nằm trong số đếm của lần kiểm sau đó
    m.thucTe = lam3_(m.thucTe + (xuat ? -sl : sl));
    if (stamp > m.stamp) m.stamp = stamp;
  });
  return map;
}

export function caGoiYHienTai_(nv) {
  const mo = banGhiDangMo_(nv.maNV);
  if (mo) return String(mo.maCa || '');
  const phut = phutTuChuoi_(nowTime_());
  let best = '', bestD = 99999;
  Object.values(mapCa_()).forEach(c => {
    if (c.trangThai !== 'HoatDong') return;
    const giua = (c.phutBatDau + c.phutKetThuc) / 2;
    const d = Math.abs(lechPhut_(phut, giua % 1440));
    if (d < bestD) { bestD = d; best = c.maCa; }
  });
  return best;
}

export function khoPhieuMoi_(nv) {
  const ton = tonGanNhat_();
  const giaNhap = giaNhapGanNhat_(nowStamp_());
  const nhom = {};
  khoDanhMuc_().forEach(h => {
    const t = ton[h.maHang];
    h.tonTruoc = t ? t.thucTe : 0;
    h.lanKiemTruoc = t ? t.stamp : '';
    h.choNhap = t ? t.choNhap : 0;
    h.choXuat = t ? t.choXuat : 0;
    if (giaNhap[h.maHang]) h.giaVon = giaNhap[h.maHang].gia;
    (nhom[h.nhomHang] = nhom[h.nhomHang] || []).push(h);
  });
  return {
    ngay: today_(),
    dsCa: caDanhSach_(),
    maCaGoiY: caGoiYHienTai_(nv),
    nhomHang: Object.keys(nhom).map(k => ({ ten: k, items: nhom[k] }))
  };
}

export function khoGui_(nv, p) {
  const items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) throw new Error('Chưa nhập số liệu mặt hàng nào.');

  const dm = {};
  khoDanhMuc_().forEach(h => { dm[h.maHang] = h; });
  const ton = tonGanNhat_();
  const id = uid_('KK');
  const stamp = nowStamp_();
  const ngay = today_();
  const maCa = String(p.maCa || caGoiYHienTai_(nv)).trim().toUpperCase();

  const rows = [], canhBao = [];
  items.forEach(it => {
    const ma = String(it.maHang || '').trim();
    const h = dm[ma];
    if (!h) return;
    if (it.thucTe === '' || it.thucTe === null || it.thucTe === undefined) return;

    const tonTruoc = ton[ma] ? ton[ma].thucTe : 0;
    const nhap = num_(it.nhapThem);
    const thucTe = num_(it.thucTe);
    const hao = Math.round((tonTruoc + nhap - thucTe) * 1000) / 1000;
    const muc = mucBao_(h);
    const duoi = muc > 0 && thucTe <= muc;
    if (duoi) canhBao.push(h.tenHang + ' còn ' + thucTe + ' ' + h.donVi + ' (báo sắp hết khi còn ' + muc + ')');

    rows.push({
      id, thoiGian: stamp, ngay, maCa,
      maNV: nv.maNV, hoTen: nv.hoTen,
      maHang: ma, tenHang: h.tenHang, donVi: h.donVi,
      tonTruoc, nhapThem: nhap, thucTe, haoHut: hao,
      duoiDinhMuc: duoi ? 'TRUE' : 'FALSE',
      ghiChu: String(it.ghiChu || ''),
      trangThaiDuyet: 'ChoDuyet',
      nguoiDuyet: '',
      thoiGianDuyet: ''
    });
  });

  if (!rows.length) throw new Error('Chưa nhập số thực tế cho mặt hàng nào.');
  withLock_(() => appendMany_(SHEETS.KIEMKHO, rows));
  ghiNhatKy_(nv, 'KiemKho', id + ' — ' + rows.length + ' mặt hàng');

  return {
    thongBao: 'Đã gửi phiếu kiểm kho ' + rows.length + ' mặt hàng.',
    maPhieu: id,
    canhBao
  };
}

export function gomPhieuKho_(rows) {
  const map = {};
  rows.forEach(r => {
    const id = String(r.id);
    if (!map[id]) {
      map[id] = {
        id, thoiGian: String(r.thoiGian || ''), ngay: dstr_(r.ngay),
        maCa: String(r.maCa || ''), maNV: String(r.maNV || ''), hoTen: String(r.hoTen || ''),
        trangThaiDuyet: String(r.trangThaiDuyet || ''),
        soMatHang: 0, soCanhBao: 0, items: []
      };
    }
    const duoi = bool_(r.duoiDinhMuc);
    map[id].soMatHang++;
    if (duoi) map[id].soCanhBao++;
    map[id].items.push({
      maHang: String(r.maHang), tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''),
      tonTruoc: num_(r.tonTruoc), nhapThem: num_(r.nhapThem), thucTe: num_(r.thucTe),
      haoHut: num_(r.haoHut), duoiDinhMuc: duoi, ghiChu: String(r.ghiChu || '')
    });
  });
  return Object.values(map).sort((a, b) => b.thoiGian.localeCompare(a.thoiGian));
}

export function khoLichSu_(nv, p) {
  const tu = dstr_(p.tuNgay) || ngayLech_(-7);
  const den = dstr_(p.denNgay) || today_();
  const rows = readAll_(SHEETS.KIEMKHO).filter(r => trongKhoang_(r.ngay, tu, den));
  const nx = readAll_(SHEETS.NHAPXUAT).filter(r => trongKhoang_(r.ngay, tu, den));
  const dem = readAll_(SHEETS.DEMKHO).filter(r => trongKhoang_(r.ngay, tu, den));
  return {
    tu, den, phieu: gomPhieuKho_(rows).slice(0, 60),
    phieuNX: gomPhieuNX_(nx).slice(0, 60), phieuDem: gomPhieuDem_(dem).slice(0, 60)
  };
}

/* ================= KIỂM ĐẾM (nhân viên đếm tồn thực tế) =================
 * Chỉ là bản ghi số đếm để quản lý duyệt và nắm tình trạng kho. KHÔNG tạo
 * phiếu kiểm kho, KHÔNG làm thay đổi tồn kho. */

function laHoaQua_(nhom) { return chuanHoaTenHang_(nhom) === 'hoa qua'; }

export function gomPhieuDem_(rows) {
  const map = {};
  rows.forEach(r => {
    const id = String(r.id);
    if (!map[id]) {
      map[id] = {
        id, thoiGian: String(r.thoiGian || ''), ngay: dstr_(r.ngay), maCa: String(r.maCa || ''),
        maNV: String(r.maNV || ''), hoTen: String(r.hoTen || ''), ghiChu: String(r.ghiChu || ''),
        trangThaiDuyet: String(r.trangThaiDuyet || ''), soLech: 0, items: []
      };
    }
    const lech = num_(r.chenhLech);
    if (lech) map[id].soLech++;
    map[id].items.push({
      maHang: String(r.maHang), tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''),
      soDem: num_(r.soDem), tonHeThong: num_(r.tonHeThong), chenhLech: lech
    });
  });
  return Object.values(map).sort((a, b) => b.thoiGian.localeCompare(a.thoiGian));
}

export function khoDem_(nv, p) {
  const items = Array.isArray(p.items) ? p.items : [];
  const dm = {};
  khoDanhMuc_().forEach(h => { dm[h.maHang] = h; });
  const ton = tonGanNhat_();
  const id = uid_('DK');
  const stamp = nowStamp_();
  const maCa = String(p.maCa || caGoiYHienTai_(nv)).trim().toUpperCase();

  const rows = [];
  items.forEach(it => {
    const ma = String(it.maHang || '').trim();
    const h = dm[ma];
    if (!h || it.soDem === '' || it.soDem === null || it.soDem === undefined) return;
    const soDem = num_(it.soDem);
    const heThong = ton[ma] ? ton[ma].thucTe : 0;
    rows.push({
      id, thoiGian: stamp, ngay: today_(), maCa, maNV: nv.maNV, hoTen: nv.hoTen,
      maHang: ma, tenHang: h.tenHang, donVi: h.donVi,
      soDem, tonHeThong: heThong, chenhLech: lam3_(soDem - heThong),
      ghiChu: String(p.ghiChu || ''), trangThaiDuyet: 'ChoDuyet', nguoiDuyet: '', thoiGianDuyet: ''
    });
  });
  if (!rows.length) throw new Error('Chưa nhập số đếm cho mặt hàng nào.');
  withLock_(() => appendMany_(SHEETS.DEMKHO, rows));
  ghiNhatKy_(nv, 'KiemDem', id + ' — ' + rows.length + ' mặt hàng');
  return { thongBao: 'Đã gửi bản kiểm kho ' + rows.length + ' mặt hàng, chờ quản lý duyệt.', maPhieu: id };
}

export function qlDuyetDem_(nv, p) {
  const id = String(p.id || '').trim();
  const rows = readAll_(SHEETS.DEMKHO).filter(r => String(r.id) === id);
  if (!rows.length) throw new Error('Không tìm thấy bản kiểm ' + id + '.');
  if (rows.some(r => String(r.trangThaiDuyet).trim() !== 'ChoDuyet')) throw new Error('Bản kiểm này đã được xử lý rồi.');
  const duyet = p.duyet !== false;
  rows.forEach(r => patchRow_(SHEETS.DEMKHO, r._row, {
    trangThaiDuyet: duyet ? 'DaDuyet' : 'TuChoi', nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_()
  }));
  ghiNhatKy_(nv, duyet ? 'DuyetKiemDem' : 'TuChoiKiemDem', id);
  return { thongBao: duyet ? 'Đã duyệt bản kiểm kho.' : 'Đã từ chối bản kiểm kho.' };
}

/* ================= NHẬP / XUẤT KHO ================= */

export function gomPhieuNX_(rows) {
  const map = {};
  rows.forEach(r => {
    const id = String(r.id);
    if (!map[id]) {
      map[id] = {
        id, loai: String(r.loai || ''), thoiGian: String(r.thoiGian || ''), ngay: dstr_(r.ngay),
        maCa: String(r.maCa || ''), maNV: String(r.maNV || ''), hoTen: String(r.hoTen || ''),
        ghiChu: String(r.ghiChu || ''), trangThaiDuyet: String(r.trangThaiDuyet || ''),
        nguoiDuyet: String(r.nguoiDuyet || ''), tongTien: 0, items: []
      };
    }
    map[id].tongTien += num_(r.thanhTien);
    map[id].items.push({
      maHang: String(r.maHang), tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''),
      soLuong: num_(r.soLuong), donGia: num_(r.donGia), thanhTien: num_(r.thanhTien),
      tonTruoc: num_(r.tonTruoc), tonSau: num_(r.tonSau)
    });
  });
  return Object.values(map).sort((a, b) => b.thoiGian.localeCompare(a.thoiGian));
}

/** Nhân viên gửi phiếu nhập hoặc xuất kho. Chờ quản lý duyệt mới tính vào tồn. */
export function khoNhapXuat_(nv, p) {
  const loai = p.loai === 'Nhap' || p.loai === 'Xuat' ? p.loai : '';
  if (!loai) throw new Error('Loại phiếu không hợp lệ (phải là nhập hoặc xuất).');
  const items = Array.isArray(p.items) ? p.items : [];

  const dm = {};
  khoDanhMuc_().forEach(h => { dm[h.maHang] = h; });
  const ton = tonGanNhat_();
  const id = uid_(loai === 'Nhap' ? 'NK' : 'XK');
  const stamp = nowStamp_();
  const ngay = dstr_(p.ngay) || today_();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ngay)) throw new Error('Ngày nhập kho không hợp lệ.');
  if (ngay > today_()) throw new Error('Không chọn được ngày trong tương lai.');
  const maCa = String(p.maCa || caGoiYHienTai_(nv)).trim().toUpperCase();

  const tonNgay = tonGanNhat_(mocNX_({ ngay, thoiGian: stamp }));
  const giaNhapTruocDo = giaNhapGanNhat_(mocNX_({ ngay, thoiGian: stamp }));
  const rows = [], thieu = [], thieuGia = [];
  items.forEach(it => {
    const ma = String(it.maHang || '').trim();
    const h = dm[ma];
    // Số lượng có thể nhập theo cách viết Việt Nam (ví dụ 8,5 kg).
    // Giữ tối đa 3 chữ số thập phân để tồn kho và báo cáo không bị sai số lẻ.
    const sl = lam3_(Math.abs(num_(it.soLuong)));
    if (!h || !sl) return;
    const t = ton[ma] || { thucTe: 0, choXuat: 0 };
    if (loai === 'Xuat') {
      const conDuocXuat = lam3_(t.thucTe - t.choXuat);
      if (sl > conDuocXuat) {
        thieu.push(h.tenHang + ': chỉ còn ' + conDuocXuat + ' ' + h.donVi +
                   (t.choXuat ? ' (đã trừ ' + t.choXuat + ' đang chờ xuất)' : ''));
        return;
      }
    }
    const giaNhap = num_(it.donGia);
    if (loai === 'Nhap' && laHoaQua_(h.nhomHang) && !(giaNhap > 0)) { thieuGia.push(h.tenHang); return; }
    const donGia = loai === 'Xuat'
      ? (giaNhapTruocDo[ma] ? giaNhapTruocDo[ma].gia : h.giaVon)
      : (giaNhap > 0 ? giaNhap : h.giaVon);
    const truocNgay = tonNgay[ma] ? tonNgay[ma].thucTe : 0;   // tồn tại ngày đã chọn
    rows.push({
      id, thoiGian: stamp, ngay, maCa, loai,
      maNV: nv.maNV, hoTen: nv.hoTen,
      maHang: ma, tenHang: h.tenHang, donVi: h.donVi,
      soLuong: sl, donGia, thanhTien: Math.round(sl * donGia),
      tonTruoc: truocNgay, tonSau: lam3_(truocNgay + (loai === 'Nhap' ? sl : -sl)),
      ghiChu: String(p.ghiChu || ''),
      trangThaiDuyet: 'ChoDuyet', nguoiDuyet: '', thoiGianDuyet: ''
    });
  });

  if (thieuGia.length) throw new Error('Hoa quả phải nhập đơn giá của ngày nhập:\n• ' + thieuGia.join('\n• '));
  if (thieu.length) throw new Error('Không đủ hàng để xuất:\n• ' + thieu.join('\n• '));
  if (!rows.length) throw new Error('Chưa nhập số lượng cho mặt hàng nào.');
  withLock_(() => appendMany_(SHEETS.NHAPXUAT, rows));
  ghiNhatKy_(nv, loai === 'Nhap' ? 'NhapKho' : 'XuatKho', id + ' — ' + rows.length + ' mặt hàng');

  return {
    thongBao: 'Đã gửi phiếu ' + (loai === 'Nhap' ? 'nhập' : 'xuất') + ' kho ' + rows.length +
              ' mặt hàng, chờ quản lý duyệt.',
    maPhieu: id
  };
}

/** Quản lý duyệt/từ chối phiếu nhập-xuất. Khi duyệt, chốt lại tồn trước/sau theo tồn lúc duyệt. */
export function qlDuyetNhapXuat_(nv, p) {
  const id = String(p.id || '').trim();
  const duyet = p.duyet !== false;
  const rows = readAll_(SHEETS.NHAPXUAT).filter(r => String(r.id) === id);
  if (!rows.length) throw new Error('Không tìm thấy phiếu ' + id + '.');
  if (rows.some(r => String(r.trangThaiDuyet).trim() !== 'ChoDuyet')) {
    throw new Error('Phiếu này đã được xử lý rồi.');
  }
  const laXuat = r => String(r.loai).trim() === 'Xuat';

  return withLock_(() => {
    if (!duyet) {
      rows.forEach(r => patchRow_(SHEETS.NHAPXUAT, r._row, {
        trangThaiDuyet: 'TuChoi', nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_()
      }));
      ghiNhatKy_(nv, 'TuChoiNhapXuat', id);
      return { thongBao: 'Đã từ chối phiếu.' };
    }

    const ton = tonGanNhat_(mocNX_(rows[0]));   // tồn ngay trước ngày của phiếu
    const tinh = {}, thieu = [], capNhat = [];
    rows.forEach(r => {
      const ma = String(r.maHang).trim();
      const truoc = tinh[ma] !== undefined ? tinh[ma] : (ton[ma] ? ton[ma].thucTe : 0);
      const sl = num_(r.soLuong);
      if (laXuat(r) && sl > truoc) thieu.push(String(r.tenHang) + ': tồn ' + truoc + ', xuất ' + sl);
      const sau = lam3_(truoc + (laXuat(r) ? -sl : sl));
      tinh[ma] = sau;
      capNhat.push({ r, truoc, sau });
    });
    if (thieu.length) {
      throw new Error('Tồn kho hiện tại không đủ để duyệt phiếu xuất này:\n• ' + thieu.join('\n• ') +
                      '\nKiểm tra lại hoặc từ chối phiếu.');
    }

    capNhat.forEach(({ r, truoc, sau }) => patchRow_(SHEETS.NHAPXUAT, r._row, {
      tonTruoc: truoc, tonSau: sau,
      trangThaiDuyet: 'DaDuyet', nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_()
    }));
    ghiNhatKy_(nv, 'DuyetNhapXuat', id);
    return { thongBao: 'Đã duyệt phiếu ' + (laXuat(rows[0]) ? 'xuất' : 'nhập') + ' kho, tồn đã được cập nhật.' };
  });
}

/** Huỷ phiếu nhập/xuất gốc, không tạo phiếu đối ứng. Phiếu bị huỷ được giữ
 * trong lịch sử nhưng không còn được tính vào tồn kho hay báo cáo nhập/xuất. */
export function qlHuyNhapXuat_(nv, p) {
  const id = String(p.id || '').trim();
  if (!id) throw new Error('Thiếu mã phiếu nhập/xuất.');
  const rows = readAll_(SHEETS.NHAPXUAT).filter(r => String(r.id) === id);
  if (!rows.length) throw new Error('Không tìm thấy phiếu ' + id + '.');

  return withLock_(() => {
    const trangThai = rows.map(r => String(r.trangThaiDuyet || '').trim());
    if (trangThai.some(tt => tt !== 'ChoDuyet' && tt !== 'DaDuyet')) {
      throw new Error('Chỉ huỷ được phiếu đang chờ duyệt hoặc đã duyệt.');
    }
    rows.forEach(r => patchRow_(SHEETS.NHAPXUAT, r._row, { trangThaiDuyet: 'DaHuy' }));
    ghiNhatKy_(nv, 'HuyNhapXuat', id + ' — ' + rows.length + ' mặt hàng; trạng thái trước khi huỷ: ' +
      (trangThai[0] === 'DaDuyet' ? 'DaDuyet' : 'ChoDuyet'));
    return { thongBao: 'Đã huỷ phiếu. Phiếu không còn tính vào tồn kho hoặc tổng nhập/xuất; lịch sử vẫn được giữ.' };
  });
}

export function qlDuyetKiemKho_(nv, p) {
  const id = String(p.id || '').trim();
  if (!id) throw new Error('Thiếu mã phiếu kiểm kho.');
  const duyet = p.duyet !== false;
  const tt = duyet ? 'DaDuyet' : 'TuChoi';

  return withLock_(() => {
    const rows = readAll_(SHEETS.KIEMKHO);
    let dem = 0;
    rows.forEach(r => {
      if (String(r.id) !== id) return;
      patchRow_(SHEETS.KIEMKHO, r._row, {
        trangThaiDuyet: tt,
        nguoiDuyet: nv.maNV,
        thoiGianDuyet: nowStamp_()
      });
      dem++;
    });
    if (!dem) throw new Error('Không tìm thấy phiếu kiểm kho ' + id);
    ghiNhatKy_(nv, duyet ? 'DuyetKiemKho' : 'TuChoiKiemKho', id + ' — ' + dem + ' dòng');
    return { thongBao: duyet ? 'Đã duyệt phiếu kiểm kho.' : 'Đã từ chối phiếu kiểm kho.' };
  });
}

export function qlDsPhieuChoDuyet_() {
  const rows = readAll_(SHEETS.KIEMKHO).filter(r =>
    String(r.trangThaiDuyet || '').trim() === 'ChoDuyet'
  );
  return { phieu: gomPhieuKho_(rows) };
}

/* ================= KIỂM KHO: NHẬP TỪ EXCEL =================
 * Mỗi sheet trong file = một ngày kiểm kho (tên sheet dạng "10-8" = ngày 10
 * tháng 8, không có năm nên suy ra từ ngày hiện tại). Bảng trong sheet có
 * đúng khuôn: Tên thực phẩm | Đơn vị tính | Kho(SL,Đơn giá,Thành tiền) |
 * Nhập(SL,Đơn giá,Thành tiền) | Xuất(...) | Tồn cuối ngày(SL). Ta chỉ cần
 * cột Kho.SL (tồn trước), Nhập.SL, Tồn cuối ngày.SL — hao hụt tính lại y
 * như phiếu kiểm kho bình thường, không tin cột Xuất có sẵn trong file.
 */

const DAU_KHOI_ = String.fromCodePoint(0x0300) + "-" + String.fromCodePoint(0x036f);
const DAU_RE_ = new RegExp("[" + DAU_KHOI_ + "]", "g");

function boDauTV_(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(DAU_RE_, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D');
}
function chuanHoaTenHang_(s) {
  return boDauTV_(s).trim().toLowerCase().replace(/\s+/g, ' ');
}
function taoMaHangTuTen_(ten, daDung) {
  let goc = boDauTV_(ten).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 18);
  if (goc.length < 2) goc = (goc + 'MH').slice(0, 2);
  let ma = goc, i = 1;
  while (daDung.has(ma)) {
    i++;
    const hau = String(i);
    ma = goc.slice(0, 20 - hau.length - 1) + '_' + hau;
  }
  daDung.add(ma);
  return ma;
}

/** Suy ra ngày ISO từ tên sheet "D-M" hoặc "D/M", chọn năm sao cho không ở tương lai. */
function ngayTuTenSheetKho_(tenSheet, homNay) {
  const m = String(tenSheet).trim().match(/^(\d{1,2})[-\/](\d{1,2})$/);
  if (!m) return null;
  const d = parseInt(m[1], 10), mo = parseInt(m[2], 10);
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
  const nam = parseInt(String(homNay).slice(0, 4), 10);
  const ghep = y => y + '-' + pad2_(mo) + '-' + pad2_(d);
  let ngay = ghep(nam);
  if (ngay > homNay) ngay = ghep(nam - 1);
  return ngay;
}

/** Đọc các dòng mặt hàng của một sheet-ngày, dừng ở dòng "Tổng" hoặc hết dữ liệu. */
function docSheetKhoExcel_(sheet) {
  const rows = xlsxUtils_.sheet_to_json(sheet, { header: 1, defval: '' });
  let batDau = -1;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][1] || '').trim() === 'Đơn vị tính') { batDau = i + 1; break; }
  }
  if (batDau < 0) return [];

  const items = [];
  for (let i = batDau; i < rows.length; i++) {
    const r = rows[i];
    const ten = String(r[0] || '').trim();
    if (!ten || boDauTV_(ten).trim().toLowerCase() === 'tong') break;
    const thucTeRaw = r[11];
    if (thucTeRaw === '' || thucTeRaw === undefined || thucTeRaw === null) continue;
    items.push({
      tenHang: ten, donVi: String(r[1] || '').trim(),
      tonTruoc: num_(r[2]), nhapThem: num_(r[5]), thucTe: num_(thucTeRaw),
      donGia: num_(r[3]) || num_(r[6]) || 0
    });
  }
  return items;
}

/** Đọc toàn bộ file (base64) thành { ngayList, boQua }, không đụng tới dữ liệu. */
function docExcelKho_(fileBase64) {
  let wb;
  try {
    wb = xlsxDoc_(Buffer.from(String(fileBase64 || ''), 'base64'), { type: 'buffer' });
  } catch {
    throw new Error('File này có vẻ không đúng định dạng Excel. Kiểm tra lại đúng file .xls/.xlsx.');
  }
  const homNay = today_();
  const boQua = [];
  const ngayList = [];
  wb.SheetNames.forEach(ten => {
    const ngay = ngayTuTenSheetKho_(ten, homNay);
    if (!ngay) { boQua.push(ten); return; }
    const items = docSheetKhoExcel_(wb.Sheets[ten]);
    if (items.length) ngayList.push({ ngay, items });
  });
  ngayList.sort((a, b) => a.ngay.localeCompare(b.ngay));
  return { ngayList, boQua };
}

/**
 * ql.nhapKhoExcel — payload.xacNhan=false (mặc định): chỉ đọc và trả bản xem
 * trước (không ghi gì). payload.xacNhan=true: ghi thật — tạo mặt hàng mới
 * nếu tên chưa có trong danh mục, rồi ghi một phiếu kiểm kho cho mỗi ngày.
 */
export function qlNhapKhoExcel_(nv, p) {
  const { ngayList: dsNgayDoc, boQua } = docExcelKho_(p.fileBase64);
  if (!dsNgayDoc.length) {
    throw new Error('File không có ngày/mặt hàng hợp lệ nào. Mỗi sheet phải tên dạng "10-8" ' +
                     'và có cột "Đơn vị tính", "Tồn cuối ngày".');
  }

  // Ngày nào đã có phiếu nhập từ Excel trước đó thì bỏ qua, để lỡ nhập lại
  // đúng file cũ (hoặc file chồng lấn ngày) không tạo dữ liệu trùng.
  const ngayDaNhap = new Set(
    readAll_(SHEETS.KIEMKHO)
      .filter(r => String(r.maCa).trim().toUpperCase() === 'NHAP-EXCEL')
      .map(r => dstr_(r.ngay))
  );
  const ngayTrungLap = dsNgayDoc.filter(x => ngayDaNhap.has(x.ngay)).map(x => x.ngay);
  const ngayList = dsNgayDoc.filter(x => !ngayDaNhap.has(x.ngay));
  const tuNgay = dsNgayDoc[0].ngay, denNgay = dsNgayDoc[dsNgayDoc.length - 1].ngay;


  const dm = {};            // maHang -> { tenHang, donVi, tonDinhMuc }
  const tenSangMa = {};     // tên đã chuẩn hoá -> maHang
  const maDaDung = new Set();
  readAll_(SHEETS.HANG).forEach(r => {
    const ma = String(r.maHang).trim().toUpperCase();
    maDaDung.add(ma);
    dm[ma] = { tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''), tonDinhMuc: num_(r.tonDinhMuc) };
    tenSangMa[chuanHoaTenHang_(r.tenHang)] = ma;
  });
  const lichSu = hangThieuTrongDanhMuc_();
  const tenLichSu = {};
  lichSu.forEach(x => { tenLichSu[chuanHoaTenHang_(x.tenHang)] = x; });

  // Mặt hàng có trong file mà danh mục chưa có (kể cả ở những ngày đã nhập
  // trước đó) thì bổ sung lại -> tải lại file cũ sẽ khôi phục món bị xoá nhầm.
  const hangMoi = [];
  dsNgayDoc.forEach(({ items }) => items.forEach(it => {
    const ten = String(it.tenHang || '').trim();
    if (!ten) return;
    const key = chuanHoaTenHang_(ten);
    if (tenSangMa[key]) return;
    const cu = tenLichSu[key];                 // món từng có trong kho -> giữ đúng mã cũ để không mất tồn
    const ma = cu ? cu.maHang : taoMaHangTuTen_(ten, maDaDung);
    maDaDung.add(ma);
    const tenDung = cu ? cu.tenHang : ten, dvDung = (cu && cu.donVi) || it.donVi || '';
    tenSangMa[key] = ma;
    dm[ma] = { tenHang: tenDung, donVi: dvDung, tonDinhMuc: 0 };
    hangMoi.push({
      maHang: ma, tenHang: tenDung, donVi: dvDung,
      nhomHang: 'Nhập từ Excel', tonDinhMuc: 0, giaVon: it.donGia || 0,
      giaBan: 0, trangThai: 'HoatDong'
    });
  }));

  const dongKho = [];
  let soCanhBao = 0;

  ngayList.forEach(({ ngay, items }) => {
    const idPhieu = uid_('KK');
    items.forEach(it => {
      const ten = String(it.tenHang || '').trim();
      if (!ten) return;
      const ma = tenSangMa[chuanHoaTenHang_(ten)];
      const h = dm[ma];
      const hao = Math.round((it.tonTruoc + it.nhapThem - it.thucTe) * 1000) / 1000;
      const duoi = h.tonDinhMuc > 0 && it.thucTe < h.tonDinhMuc;
      if (duoi) soCanhBao++;

      dongKho.push({
        id: idPhieu, thoiGian: ngay + ' 12:00:00', ngay, maCa: 'NHAP-EXCEL',
        maNV: nv.maNV, hoTen: nv.hoTen,
        maHang: ma, tenHang: h.tenHang || ten, donVi: h.donVi || it.donVi || '',
        tonTruoc: it.tonTruoc, nhapThem: it.nhapThem, thucTe: it.thucTe, haoHut: hao,
        duoiDinhMuc: duoi ? 'TRUE' : 'FALSE',
        ghiChu: String(p.ghiChu || ''),
        trangThaiDuyet: 'DaDuyet',
        nguoiDuyet: nv.maNV,
        thoiGianDuyet: nowStamp_()
      });
    });
  });

  if (ngayList.length && !dongKho.length) {
    throw new Error('File không có dòng mặt hàng nào có "Tồn cuối ngày" để nhập.');
  }

  if (p.xacNhan && !dongKho.length && !hangMoi.length) {
    throw new Error('Cả ' + dsNgayDoc.length + ' ngày trong file đã được nhập từ Excel trước đó rồi ' +
                     '(xem lại ở tab "Phiếu kiểm"). Không có gì để nhập thêm.');
  }

  if (!p.xacNhan) {
    return {
      xemTruoc: true,
      soNgay: ngayList.length,
      tuNgay, denNgay,
      soDong: dongKho.length, soHangMoi: hangMoi.length,
      tenHangMoi: hangMoi.map(h => h.tenHang),
      sheetBoQua: boQua,
      ngayTrungLap
    };
  }

  withLock_(() => {
    if (hangMoi.length) appendMany_(SHEETS.HANG, hangMoi);
    if (dongKho.length) appendMany_(SHEETS.KIEMKHO, dongKho);
  });
  ghiNhatKy_(nv, 'NhapKhoExcel',
    tuNgay + ' -> ' + denNgay + ' -- ' + dongKho.length + ' dong, ' + hangMoi.length + ' mat hang moi');

  if (!dongKho.length) {
    return {
      thongBao: 'Không có ngày mới để nhập. Đã bổ sung ' + hangMoi.length + ' mặt hàng còn thiếu vào danh mục: ' +
                hangMoi.map(x => x.tenHang).join(', ') + '.',
      soDong: 0, soHangMoi: hangMoi.length, soCanhBao: 0
    };
  }
  return {
    thongBao: 'Đã nhập kho ' + ngayList.length + ' ngày (' + tuNgay + ' → ' + denNgay + '), ' +
              dongKho.length + ' dòng' +
              (hangMoi.length ? ', tạo mới ' + hangMoi.length + ' mặt hàng' : '') + '.' +
              (ngayTrungLap.length ? '\nBỏ qua ' + ngayTrungLap.length + ' ngày đã nhập trước đó.' : '') +
              (boQua.length ? '\nBỏ qua sheet không đúng định dạng ngày: ' + boQua.join(', ') : ''),
    soDong: dongKho.length, soHangMoi: hangMoi.length, soCanhBao
  };
}

/* ================= GIAO CA ================= */

export function gcDanhSachNguoiNhan_(nv) {
  const ma = String(nv.maNV).trim().toUpperCase();
  return readAll_(SHEETS.NHANVIEN)
    .filter(r => String(r.trangThai).trim() === 'DangLam' && String(r.maNV).trim().toUpperCase() !== ma)
    .map(r => ({ maNV: String(r.maNV).trim(), hoTen: String(r.hoTen || ''), chucVu: String(r.chucVu || '') }));
}

function dinhDangTien_(n) {
  return String(Math.round(num_(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + 'đ';
}

export function gcGui_(nv, p) {
  const maCa = String(p.maCa || caGoiYHienTai_(nv)).trim().toUpperCase();
  if (!maCa) throw new Error('Chưa chọn ca.');

  const nvMap = mapNhanVien_();
  const maNhan = String(p.maNVNhan || '').trim().toUpperCase();
  if (maNhan && !nvMap[maNhan]) throw new Error('Người nhận ca không hợp lệ.');
  if (maNhan && maNhan === String(nv.maNV).trim().toUpperCase()) {
    throw new Error('Không thể giao ca cho chính mình.');
  }

  const tienDauCa = num_(p.tienDauCa);
  const tienMatCuoiCa = num_(p.tienMatCuoiCa);
  const tienChuyenKhoan = num_(p.tienChuyenKhoan);
  const tongDoanhThu = num_(p.tongDoanhThu);
  const kyVong = tienDauCa + (tongDoanhThu - tienChuyenKhoan);
  const chenh = Math.round(tienMatCuoiCa - kyVong);

  const rec = {
    id: uid_('GC'), thoiGian: nowStamp_(), ngay: today_(), maCa,
    maNVGiao: nv.maNV, tenNVGiao: nv.hoTen,
    maNVNhan: maNhan, tenNVNhan: maNhan ? nvMap[maNhan].hoTen : '',
    tienDauCa, tienMatCuoiCa, tienChuyenKhoan, tongDoanhThu,
    soHoaDon: num_(p.soHoaDon), tienNopVe: num_(p.tienNopVe), chenhLech: chenh,
    tinhTrangThietBi: String(p.tinhTrangThietBi || 'Bình thường'),
    vanDe: String(p.vanDe || ''), ghiChu: String(p.ghiChu || ''),
    trangThai: maNhan ? 'ChoXacNhan' : 'DaXacNhan',
    thoiGianXacNhan: maNhan ? '' : nowStamp_()
  };

  withLock_(() => appendObj_(SHEETS.GIAOCA, rec));
  ghiNhatKy_(nv, 'GiaoCa', maCa + ' — doanh thu ' + tongDoanhThu + ', lệch ' + chenh);

  let tb = 'Đã gửi biên bản giao ca.';
  if (maNhan) tb += ' Chờ ' + nvMap[maNhan].hoTen + ' xác nhận.';
  if (chenh !== 0) tb += ' Quỹ tiền mặt ' + (chenh > 0 ? 'dư ' : 'thiếu ') + dinhDangTien_(Math.abs(chenh)) + '.';

  return { thongBao: tb, chenhLech: chenh, id: rec.id };
}

function mapGiaoCa_(r) {
  return {
    id: String(r.id), thoiGian: String(r.thoiGian || ''), ngay: dstr_(r.ngay),
    maCa: String(r.maCa || ''),
    maNVGiao: String(r.maNVGiao || ''), tenNVGiao: String(r.tenNVGiao || ''),
    maNVNhan: String(r.maNVNhan || ''), tenNVNhan: String(r.tenNVNhan || ''),
    tienDauCa: num_(r.tienDauCa), tienMatCuoiCa: num_(r.tienMatCuoiCa),
    tienChuyenKhoan: num_(r.tienChuyenKhoan), tongDoanhThu: num_(r.tongDoanhThu),
    soHoaDon: num_(r.soHoaDon), tienNopVe: num_(r.tienNopVe), chenhLech: num_(r.chenhLech),
    tinhTrangThietBi: String(r.tinhTrangThietBi || ''), vanDe: String(r.vanDe || ''),
    ghiChu: String(r.ghiChu || ''), trangThai: String(r.trangThai || ''),
    thoiGianXacNhan: String(r.thoiGianXacNhan || '')
  };
}

export function gcDanhSach_(nv, p) {
  const tu = dstr_(p.tuNgay) || ngayLech_(-7);
  const den = dstr_(p.denNgay) || today_();
  const ma = String(nv.maNV).trim().toUpperCase();
  const laQL = laQuanLy_(nv);

  const ds = readAll_(SHEETS.GIAOCA)
    .filter(r => trongKhoang_(r.ngay, tu, den))
    .filter(r => laQL ||
      String(r.maNVGiao).trim().toUpperCase() === ma ||
      String(r.maNVNhan).trim().toUpperCase() === ma)
    .map(mapGiaoCa_)
    .sort((a, b) => b.thoiGian.localeCompare(a.thoiGian));

  return { tu, den, danhSach: ds.slice(0, 100) };
}

export function gcChoToiXacNhan_(nv) {
  const ma = String(nv.maNV).trim().toUpperCase();
  return {
    danhSach: readAll_(SHEETS.GIAOCA)
      .filter(r => String(r.maNVNhan).trim().toUpperCase() === ma &&
                   String(r.trangThai).trim() === 'ChoXacNhan')
      .map(mapGiaoCa_)
  };
}

export function gcXacNhan_(nv, p) {
  const r = findBy_(SHEETS.GIAOCA, 'id', p.id);
  if (!r) throw new Error('Không tìm thấy biên bản.');
  const ma = String(nv.maNV).trim().toUpperCase();
  if (String(r.maNVNhan).trim().toUpperCase() !== ma && !laQuanLy_(nv)) {
    throw new Error('Bạn không phải người nhận ca này.');
  }
  if (String(r.trangThai).trim() === 'DaXacNhan') throw new Error('Biên bản đã được xác nhận.');

  patchRow_(SHEETS.GIAOCA, r._row, {
    trangThai: 'DaXacNhan',
    thoiGianXacNhan: nowStamp_(),
    ghiChu: [String(r.ghiChu || ''), 'Xác nhận bởi ' + nv.hoTen + (p.ghiChu ? ': ' + p.ghiChu : '')]
      .filter(Boolean).join(' | ')
  });
  ghiNhatKy_(nv, 'XacNhanGiaoCa', String(r.id));
  return { thongBao: 'Đã xác nhận nhận ca.' };
}

/* ================= LƯƠNG =================
 * Mọi ca tính như nhau: giờ công × lương/giờ. Không hệ số, không phạt trễ.
 */

export function tinhLuongThang_(thang, chiMaNV) {
  const k = khoangThang_(thang);
  const dsCa = mapCa_();
  const nvMap = mapNhanVien_();
  const luongGioMD = getCfgNum_('luongGioMacDinh', 25000);
  const phuCapMD = getCfgNum_('phuCapCaMacDinh', 0);
  const nguong = getCfgNum_('nguongPhutTinhPhuCap', 240);
  const loc = chiMaNV ? String(chiMaNV).trim().toUpperCase() : '';

  const kq = {};
  function slot(maNV) {
    const ma = String(maNV).trim().toUpperCase();
    if (!kq[ma]) {
      const nv = nvMap[ma];
      kq[ma] = {
        maNV: ma, hoTen: nv ? String(nv.hoTen || '') : ma,
        chucVu: nv ? String(nv.chucVu || '') : '',
        trangThaiNV: nv ? String(nv.trangThai || '') : 'KhongTonTai',
        luongTheoGio: nv ? (num_(nv.luongTheoGio) || luongGioMD) : luongGioMD,
        phuCapCa: nv ? (num_(nv.phuCapCa) || phuCapMD) : phuCapMD,
        soCa: 0, tongPhutLam: 0, soCaThieuGio: 0,
        luongCa: 0, phuCap: 0, thuong: 0, phat: 0,
        chiTiet: [], thuongPhat: []
      };
    }
    return kq[ma];
  }

  readAll_(SHEETS.CHAMCONG).forEach(r => {
    if (String(r.trangThai).trim() !== 'HoanThanh') return;
    if (!trongKhoang_(r.ngay, k.tu, k.den)) return;
    const ma = String(r.maNV).trim().toUpperCase();
    if (loc && ma !== loc) return;

    const s = slot(ma);
    const ca = dsCa[String(r.maCa).trim().toUpperCase()];
    const phut = num_(r.soPhutLam);

    const tienCa = Math.round((phut / 60) * s.luongTheoGio);
    const duPhuCap = phut >= nguong;
    const pc = duPhuCap ? s.phuCapCa : 0;

    s.soCa++;
    s.tongPhutLam += phut;
    if (!duPhuCap) s.soCaThieuGio++;
    s.luongCa += tienCa;
    s.phuCap += pc;

    s.chiTiet.push({
      ngay: dstr_(r.ngay), maCa: String(r.maCa || ''),
      tenCa: ca ? ca.tenCa : String(r.maCa || ''),
      gioVao: tstr_(r.gioVao), gioRa: tstr_(r.gioRa),
      soPhutLam: phut, gio: Math.round(phut / 6) / 10,
      tienCa, phuCap: pc, thanhTien: tienCa + pc
    });
  });

  readAll_(SHEETS.THUONGPHAT).forEach(r => {
    if (String(r.thang).slice(0, 7) !== k.thang) return;
    const ma = String(r.maNV).trim().toUpperCase();
    if (loc && ma !== loc) return;
    const s = slot(ma);
    const tien = num_(r.soTien);
    const laThuong = String(r.loai).trim() === 'Thuong';
    if (laThuong) s.thuong += tien; else s.phat += tien;
    s.thuongPhat.push({
      id: String(r.id), loai: laThuong ? 'Thuong' : 'Phat',
      soTien: tien, lyDo: String(r.lyDo || ''), thoiGian: String(r.thoiGian || '')
    });
  });

  if (!loc) {
    Object.keys(nvMap).forEach(ma => {
      if (String(nvMap[ma].trangThai).trim() === 'DangLam') slot(ma);
    });
  } else if (nvMap[loc]) {
    slot(loc);
  }

  const daChot = {};
  readAll_(SHEETS.BANGLUONG).forEach(r => {
    if (String(r.thang).slice(0, 7) === k.thang) {
      daChot[String(r.maNV).trim().toUpperCase()] = String(r.trangThai || '');
    }
  });

  const ds = Object.values(kq).map(s => {
    s.tongGio = Math.round(s.tongPhutLam / 6) / 10;
    s.thucNhan = Math.round(s.luongCa + s.phuCap + s.thuong - s.phat);
    s.daChot = daChot[s.maNV] || '';
    s.chiTiet.sort((a, b) => a.ngay.localeCompare(b.ngay) || a.gioVao.localeCompare(b.gioVao));
    return s;
  }).sort((a, b) => b.thucNhan - a.thucNhan || a.hoTen.localeCompare(b.hoTen));

  return { thang: k.thang, tu: k.tu, den: k.den, danhSach: ds };
}

export function luongCuaToi_(nv, p) {
  const r = tinhLuongThang_(p.thang, nv.maNV);
  const me = r.danhSach[0] || null;
  return {
    thang: r.thang, tu: r.tu, den: r.den,
    luong: me,
    congThuc: {
      luongTheoGio: me ? me.luongTheoGio : 0,
      phuCapCa: me ? me.phuCapCa : 0,
      nguongPhutTinhPhuCap: getCfgNum_('nguongPhutTinhPhuCap', 240)
    }
  };
}

/* ================= QUẢN LÝ: TỔNG QUAN ================= */

export function qlTongQuan_(nv, p) {
  const homNay = dstr_(p.ngay) || today_();
  const homQua = ngayLech_(-1);
  const dsCa = mapCa_();
  const cc = readAll_(SHEETS.CHAMCONG);

  let dangLam = 0, caHomNay = 0, phutHomNay = 0, ngoaiVung = 0, quenRa = 0;
  const danhSachHomNay = [];

  cc.forEach(r => {
    const ngay = dstr_(r.ngay);
    if (String(r.trangThai).trim() === 'DangLam') {
      // Ca mở từ trước hôm qua là ca bỏ quên, không phải người đang đứng quán.
      if (ngay < homQua) quenRa++; else dangLam++;
    }
    if (ngay !== homNay) return;
    caHomNay++;
    phutHomNay += num_(r.soPhutLam);
    if (bool_(r.ngoaiVung)) ngoaiVung++;
    const c = dsCa[String(r.maCa).trim().toUpperCase()];
    danhSachHomNay.push({
      id: String(r.id), maNV: String(r.maNV), hoTen: String(r.hoTen || ''),
      maCa: String(r.maCa || ''), tenCa: c ? c.tenCa : String(r.maCa || ''),
      gioVao: tstr_(r.gioVao), gioRa: tstr_(r.gioRa),
      soPhutLam: num_(r.soPhutLam),
      trangThai: String(r.trangThai || ''), ngoaiVung: bool_(r.ngoaiVung),
      ngoaiLich: bool_(r.ngoaiLich), ghiChu: String(r.ghiChu || '')
    });
  });

  const choDuyet = readAll_(SHEETS.LICH).filter(r => String(r.trangThai).trim() === 'ChoDuyet').length;

  const gc = readAll_(SHEETS.GIAOCA);
  const choXacNhan = gc.filter(r => String(r.trangThai).trim() === 'ChoXacNhan').length;
  let doanhThuHomNay = 0, lechQuyHomNay = 0, soBienBanHomNay = 0;
  gc.forEach(r => {
    if (dstr_(r.ngay) !== homNay) return;
    soBienBanHomNay++;
    doanhThuHomNay += num_(r.tongDoanhThu);
    lechQuyHomNay += num_(r.chenhLech);
  });

  const ton = tonGanNhat_();
  const cbKho = [];
  khoDanhMuc_().forEach(h => {
    const muc = mucBao_(h);
    if (muc <= 0) return;
    const t = ton[h.maHang];
    if (t && t.thucTe <= muc) {
      cbKho.push({ tenHang: h.tenHang, con: t.thucTe, donVi: h.donVi, dinhMuc: muc });
    }
  });

  const soNV = readAll_(SHEETS.NHANVIEN).filter(r => String(r.trangThai).trim() === 'DangLam').length;
  const luong = tinhLuongThang_(thangHienTai_());
  const tongLuong = luong.danhSach.reduce((s, x) => s + x.thucNhan, 0);

  return {
    ngay: homNay, serverTime: nowStamp_(),
    soNhanVien: soNV,
    dangLam, quenChamRa: quenRa,
    caHomNay, gioHomNay: Math.round(phutHomNay / 6) / 10,
    ngoaiVung,
    caChoDuyet: choDuyet, giaoCaChoXacNhan: choXacNhan,
    khoChoDuyet: [SHEETS.KIEMKHO, SHEETS.NHAPXUAT, SHEETS.DEMKHO].reduce((tong, ten) => tong + new Set(
      readAll_(ten).filter(r => String(r.trangThaiDuyet || '').trim() === 'ChoDuyet').map(r => String(r.id))
    ).size, 0),
    doanhThuHomNay, lechQuyHomNay, soBienBanHomNay,
    canhBaoKho: cbKho.slice(0, 12), soCanhBaoKho: cbKho.length,
    thangHienTai: luong.thang, tongLuongTamTinh: tongLuong,
    danhSachHomNay: danhSachHomNay.sort((a, b) => (b.gioVao || '').localeCompare(a.gioVao || ''))
  };
}

export function qlDangTrongCa_() {
  const dsCa = mapCa_();
  const homNay = today_();
  const homQua = ngayLech_(-1);
  const ds = readAll_(SHEETS.CHAMCONG)
    .filter(r => String(r.trangThai).trim() === 'DangLam')
    .map(r => {
      const c = dsCa[String(r.maCa).trim().toUpperCase()];
      const ngay = dstr_(r.ngay);
      let daLam = phutTuChuoi_(nowTime_()) - phutTuChuoi_(tstr_(r.gioVao));
      if (ngay !== homNay || daLam < 0) daLam += 1440;
      return {
        id: String(r.id), maNV: String(r.maNV), hoTen: String(r.hoTen || ''),
        ngay, maCa: String(r.maCa || ''), tenCa: c ? c.tenCa : '',
        gioVao: tstr_(r.gioVao), daLamPhut: daLam, boQuen: ngay < homQua,
        ngoaiVung: bool_(r.ngoaiVung)
      };
    })
    .sort((a, b) => (a.ngay + a.gioVao).localeCompare(b.ngay + b.gioVao));
  return { serverTime: nowStamp_(), danhSach: ds };
}

/* ================= QUẢN LÝ: NHÂN VIÊN ================= */

export function qlDsNhanVien_() {
  return {
    danhSach: readAll_(SHEETS.NHANVIEN).map(r => ({
      maNV: String(r.maNV).trim(), hoTen: String(r.hoTen || ''),
      soDienThoai: String(r.soDienThoai || ''), chucVu: String(r.chucVu || 'NhanVien').trim(),
      luongTheoGio: num_(r.luongTheoGio), phuCapCa: num_(r.phuCapCa),
      ngayVaoLam: dstr_(r.ngayVaoLam), trangThai: String(r.trangThai || 'DangLam').trim(),
      doiPinLanDau: bool_(r.doiPinLanDau), ghiChu: String(r.ghiChu || '')
    })),
    macDinh: {
      luongGioMacDinh: getCfgNum_('luongGioMacDinh', 25000),
      phuCapCaMacDinh: getCfgNum_('phuCapCaMacDinh', 0)
    }
  };
}

export function qlLuuNhanVien_(nv, p) {
  const ma = String(p.maNV || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,20}$/.test(ma)) {
    throw new Error('Mã nhân viên chỉ gồm chữ/số, 2–20 ký tự (vd: NV002).');
  }
  if (!String(p.hoTen || '').trim()) throw new Error('Chưa nhập họ tên.');

  return withLock_(() => {
    const cu = findBy_(SHEETS.NHANVIEN, 'maNV', ma);

    if (!cu) {
      const pinDau = String(p.pin || '1234').trim();
      if (!/^\d{4,10}$/.test(pinDau)) throw new Error('PIN ban đầu phải là 4–10 chữ số.');
      taoNhanVien_({
        maNV: ma, hoTen: p.hoTen, soDienThoai: p.soDienThoai, chucVu: p.chucVu,
        luongTheoGio: p.luongTheoGio, phuCapCa: p.phuCapCa,
        ngayVaoLam: p.ngayVaoLam, trangThai: p.trangThai || 'DangLam', ghiChu: p.ghiChu
      }, pinDau);
      ghiNhatKy_(nv, 'ThemNhanVien', ma);
      return { thongBao: 'Đã thêm ' + p.hoTen + ' (PIN đăng nhập: ' + pinDau + ').' };
    }

    // Không cho tự hạ quyền chính mình -> tránh khoá hết cửa quản lý
    if (ma === String(nv.maNV).trim().toUpperCase()) {
      if (String(p.chucVu).trim() !== 'QuanLy') {
        throw new Error('Không thể tự bỏ quyền quản lý của chính mình.');
      }
      if (String(p.trangThai || 'DangLam').trim() !== 'DangLam') {
        throw new Error('Không thể tự khoá tài khoản của chính mình.');
      }
    }

    patchRow_(SHEETS.NHANVIEN, cu._row, {
      hoTen: String(p.hoTen).trim(),
      soDienThoai: String(p.soDienThoai || '').trim(),
      chucVu: String(p.chucVu).trim() === 'QuanLy' ? 'QuanLy' : 'NhanVien',
      luongTheoGio: num_(p.luongTheoGio),
      phuCapCa: num_(p.phuCapCa),
      ngayVaoLam: dstr_(p.ngayVaoLam) || dstr_(cu.ngayVaoLam),
      trangThai: String(p.trangThai || 'DangLam').trim(),
      ghiChu: String(p.ghiChu || '')
    });
    ghiNhatKy_(nv, 'SuaNhanVien', ma);
    return { thongBao: 'Đã cập nhật ' + p.hoTen + '.' };
  });
}

export function qlResetPin_(nv, p) {
  const ma = String(p.maNV || '').trim().toUpperCase();
  const cu = findBy_(SHEETS.NHANVIEN, 'maNV', ma);
  if (!cu) throw new Error('Không tìm thấy nhân viên.');
  const pin = String(p.pin || '1234').trim();
  if (!/^\d{4,10}$/.test(pin)) throw new Error('PIN phải là 4–10 chữ số.');

  const s = taoHashPin_(pin);
  patchRow_(SHEETS.NHANVIEN, cu._row, { pinHash: s.hash, pinSalt: s.salt, doiPinLanDau: 'TRUE' });
  ghiNhatKy_(nv, 'ResetPin', ma);
  return { thongBao: 'Đã đặt PIN của ' + cu.hoTen + ' thành ' + pin + '. Nhân viên phải đổi PIN khi đăng nhập.' };
}

/* ================= QUẢN LÝ: CHẤM CÔNG ================= */

function tinhLaiChamCong_(maCa, gioVao, gioRa) {
  const ca = mapCa_()[String(maCa).trim().toUpperCase()];
  const pVao = phutTuChuoi_(gioVao);
  if (pVao < 0) throw new Error('Giờ vào không hợp lệ (định dạng HH:mm).');

  const out = {};

  if (!gioRa) {
    out.soPhutLam = '';
    out.soPhutVeSom = '';
    out.trangThai = 'DangLam';
    return out;
  }
  const pRa = phutTuChuoi_(gioRa);
  if (pRa < 0) throw new Error('Giờ ra không hợp lệ (định dạng HH:mm).');

  let lam = pRa - pVao;
  if (lam < 0) lam += 1440;
  if (lam > 1080) throw new Error('Ca dài hơn 18 tiếng, kiểm tra lại giờ.');

  out.soPhutLam = lamTron_(Math.max(0, lam - (ca ? ca.soPhutNghi : 0)));
  out.soPhutVeSom = ca ? Math.max(0, lechPhut_(ca.phutKetThuc % 1440, pRa)) : 0;
  out.trangThai = 'HoanThanh';
  return out;
}

export function qlChamCong_(nv, p) {
  const k = p.thang ? khoangThang_(p.thang) : {
    tu: dstr_(p.tuNgay) || ngayLech_(-14),
    den: dstr_(p.denNgay) || today_()
  };
  const locNV = String(p.maNV || '').trim().toUpperCase();
  const dsCa = mapCa_();

  const ds = readAll_(SHEETS.CHAMCONG)
    .filter(r => trongKhoang_(r.ngay, k.tu, k.den))
    .filter(r => !locNV || String(r.maNV).trim().toUpperCase() === locNV)
    .map(r => {
      const c = dsCa[String(r.maCa).trim().toUpperCase()];
      return {
        id: String(r.id), maNV: String(r.maNV), hoTen: String(r.hoTen || ''),
        ngay: dstr_(r.ngay), maCa: String(r.maCa || ''), tenCa: c ? c.tenCa : String(r.maCa || ''),
        gioVao: tstr_(r.gioVao), gioRa: tstr_(r.gioRa),
        soPhutLam: num_(r.soPhutLam), soPhutVeSom: num_(r.soPhutVeSom),
        trangThai: String(r.trangThai || ''),
        ngoaiVung: bool_(r.ngoaiVung), ngoaiLich: bool_(r.ngoaiLich),
        khoangCachVao: r.khoangCachVao === '' ? '' : num_(r.khoangCachVao),
        ghiChu: String(r.ghiChu || ''), nguoiSua: String(r.nguoiSua || '')
      };
    })
    .sort((a, b) => (b.ngay + b.gioVao).localeCompare(a.ngay + a.gioVao));

  const tongPhut = ds.reduce((s, r) => s + r.soPhutLam, 0);
  return {
    tu: k.tu, den: k.den, danhSach: ds,
    tong: { soCa: ds.length, tongGio: Math.round(tongPhut / 6) / 10 }
  };
}

export function qlSuaChamCong_(nv, p) {
  const r = findBy_(SHEETS.CHAMCONG, 'id', p.id);
  if (!r) throw new Error('Không tìm thấy bản ghi chấm công.');

  const ngay = dstr_(p.ngay) || dstr_(r.ngay);
  const maCa = String(p.maCa || r.maCa).trim().toUpperCase();
  const gioVao = tstr_(p.gioVao !== undefined ? p.gioVao : r.gioVao);
  const gioRa = tstr_(p.gioRa !== undefined ? p.gioRa : r.gioRa);

  const tinh = tinhLaiChamCong_(maCa, gioVao, gioRa);
  patchRow_(SHEETS.CHAMCONG, r._row, {
    ngay, maCa, gioVao, gioRa,
    soPhutLam: tinh.soPhutLam, soPhutVeSom: tinh.soPhutVeSom,
    trangThai: tinh.trangThai,
    ghiChu: String(p.ghiChu !== undefined ? p.ghiChu : (r.ghiChu || '')),
    nguoiSua: nv.maNV, thoiGianSua: nowStamp_()
  });
  ghiNhatKy_(nv, 'SuaChamCong', p.id + ' -> ' + ngay + ' ' + gioVao + '-' + gioRa);
  return { thongBao: 'Đã cập nhật công của ' + r.hoTen + ' ngày ' + ngay + '.' };
}

export function qlThemChamCong_(nv, p) {
  const ma = String(p.maNV || '').trim().toUpperCase();
  const nvT = findBy_(SHEETS.NHANVIEN, 'maNV', ma);
  if (!nvT) throw new Error('Không tìm thấy nhân viên.');
  const ngay = dstr_(p.ngay);
  if (!ngay) throw new Error('Chưa chọn ngày.');
  const maCa = String(p.maCa || '').trim().toUpperCase();
  if (!mapCa_()[maCa]) throw new Error('Chưa chọn ca.');

  const tinh = tinhLaiChamCong_(maCa, tstr_(p.gioVao), tstr_(p.gioRa));
  withLock_(() => appendObj_(SHEETS.CHAMCONG, {
    id: uid_('CC'), maNV: ma, hoTen: nvT.hoTen, ngay, maCa,
    gioVao: tstr_(p.gioVao), gioRa: tstr_(p.gioRa),
    soPhutLam: tinh.soPhutLam, soPhutVeSom: tinh.soPhutVeSom,
    trangThai: tinh.trangThai,
    viTriVao: '', khoangCachVao: '', viTriRa: '', khoangCachRa: '',
    ngoaiVung: 'FALSE', ngoaiLich: 'FALSE', anhVao: '', anhRa: '',
    ghiChu: String(p.ghiChu || 'Quản lý nhập tay'),
    nguoiSua: nv.maNV, thoiGianSua: nowStamp_()
  }));
  ghiNhatKy_(nv, 'ThemChamCong', ma + ' ' + ngay + ' ' + maCa);
  return { thongBao: 'Đã thêm công cho ' + nvT.hoTen + ' ngày ' + ngay + '.' };
}

export function qlXoaChamCong_(nv, p) {
  const r = findBy_(SHEETS.CHAMCONG, 'id', p.id);
  if (!r) throw new Error('Không tìm thấy bản ghi.');
  deleteRow_(SHEETS.CHAMCONG, r._row);
  ghiNhatKy_(nv, 'XoaChamCong', p.id + ' (' + r.maNV + ' ' + dstr_(r.ngay) + ')');
  return { thongBao: 'Đã xoá bản ghi chấm công.' };
}

/* ================= QUẢN LÝ: LỊCH CA ================= */

export function qlLichCa_(nv, p) {
  const tu = dstr_(p.tuNgay) || today_();
  const den = dstr_(p.denNgay) || ngayLech_(13);
  const dsCa = mapCa_();

  const ds = readAll_(SHEETS.LICH)
    .filter(r => trongKhoang_(r.ngay, tu, den))
    .filter(r => !p.chiChoDuyet || String(r.trangThai).trim() === 'ChoDuyet')
    .map(r => {
      const c = dsCa[String(r.maCa).trim().toUpperCase()];
      return {
        id: String(r.id), maNV: String(r.maNV), hoTen: String(r.hoTen || ''),
        ngay: dstr_(r.ngay), maCa: String(r.maCa || ''), tenCa: c ? c.tenCa : String(r.maCa || ''),
        gioBatDau: c ? c.gioBatDau : '', gioKetThuc: c ? c.gioKetThuc : '',
        trangThai: String(r.trangThai || ''),
        ghiChuNV: String(r.ghiChuNV || ''), ghiChuQL: String(r.ghiChuQL || ''),
        thoiGianTao: String(r.thoiGianTao || '')
      };
    })
    .sort((a, b) => a.ngay.localeCompare(b.ngay) || a.gioBatDau.localeCompare(b.gioBatDau) ||
                    a.hoTen.localeCompare(b.hoTen));

  return {
    tu, den, danhSach: ds, dsCa: caDanhSach_(),
    dsNhanVien: readAll_(SHEETS.NHANVIEN)
      .filter(r => String(r.trangThai).trim() === 'DangLam')
      .map(r => ({ maNV: String(r.maNV).trim(), hoTen: String(r.hoTen || '') }))
  };
}

export function qlDuyetCa_(nv, p) {
  const ids = Array.isArray(p.ids) ? p.ids : [p.id];
  const duyet = !!p.duyet;
  const rows = readAll_(SHEETS.LICH);
  let n = 0;
  ids.forEach(id => {
    const r = rows.find(x => String(x.id) === String(id));
    if (!r) return;
    patchRow_(SHEETS.LICH, r._row, {
      trangThai: duyet ? 'DaDuyet' : 'TuChoi',
      ghiChuQL: String(p.ghiChu || ''),
      nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_()
    });
    n++;
  });
  ghiNhatKy_(nv, duyet ? 'DuyetCa' : 'TuChoiCa', ids.join(','));
  return { thongBao: (duyet ? 'Đã duyệt ' : 'Đã từ chối ') + n + ' ca.' };
}

export function qlXepCa_(nv, p) {
  const items = Array.isArray(p.items) ? p.items : [{ maNV: p.maNV, ngay: p.ngay, maCa: p.maCa }];
  const nvMap = mapNhanVien_();
  const dsCa = mapCa_();

  return withLock_(() => {
    const daCo = new Set();
    readAll_(SHEETS.LICH).forEach(r => {
      if (['Huy', 'TuChoi'].includes(String(r.trangThai).trim())) return;
      daCo.add(String(r.maNV).trim().toUpperCase() + '|' + dstr_(r.ngay) + '|' +
               String(r.maCa).trim().toUpperCase());
    });

    const them = [];
    items.forEach(it => {
      const ma = String(it.maNV || '').trim().toUpperCase();
      const ngay = dstr_(it.ngay);
      const maCa = String(it.maCa || '').trim().toUpperCase();
      if (!nvMap[ma] || !ngay || !dsCa[maCa]) return;
      const key = ma + '|' + ngay + '|' + maCa;
      if (daCo.has(key)) return;
      daCo.add(key);
      them.push({
        id: uid_('LC'), maNV: ma, hoTen: nvMap[ma].hoTen, ngay, maCa,
        trangThai: 'DuocXep', ghiChuNV: '', ghiChuQL: String(p.ghiChu || ''),
        nguoiTao: nv.maNV, thoiGianTao: nowStamp_(),
        nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_()
      });
    });

    if (!them.length) throw new Error('Không xếp được ca nào (trùng lịch hoặc dữ liệu không hợp lệ).');
    appendMany_(SHEETS.LICH, them);
    ghiNhatKy_(nv, 'XepCa', them.map(t => t.maNV + ' ' + t.ngay + ' ' + t.maCa).join(', '));
    return { thongBao: 'Đã xếp ' + them.length + ' ca.' };
  });
}

export function qlXoaLichCa_(nv, p) {
  const r = findBy_(SHEETS.LICH, 'id', p.id);
  if (!r) throw new Error('Không tìm thấy ca.');
  deleteRow_(SHEETS.LICH, r._row);
  ghiNhatKy_(nv, 'XoaLichCa', p.id);
  return { thongBao: 'Đã xoá ca khỏi lịch.' };
}

export function qlLuuCa_(nv, p) {
  const ma = String(p.maCa || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,10}$/.test(ma)) throw new Error('Mã ca chỉ gồm chữ/số, 2–10 ký tự (vd: CA1).');
  if (phutTuChuoi_(tstr_(p.gioBatDau)) < 0) throw new Error('Giờ bắt đầu không hợp lệ (HH:mm).');
  if (phutTuChuoi_(tstr_(p.gioKetThuc)) < 0) throw new Error('Giờ kết thúc không hợp lệ (HH:mm).');

  const obj = {
    maCa: ma, tenCa: String(p.tenCa || ma).trim(),
    gioBatDau: tstr_(p.gioBatDau), gioKetThuc: tstr_(p.gioKetThuc),
    soPhutNghi: num_(p.soPhutNghi),
    trangThai: String(p.trangThai || 'HoatDong').trim(), ghiChu: String(p.ghiChu || '')
  };
  const cu = findBy_(SHEETS.CA, 'maCa', ma);
  if (cu) writeRow_(SHEETS.CA, cu._row, obj); else appendObj_(SHEETS.CA, obj);
  setCfgNhieu_({ ['soNguoiCanCa_' + ma]: String(Math.max(0, num_(p.soNguoiCan))) });
  ghiNhatKy_(nv, 'LuuCa', ma);
  return { thongBao: 'Đã lưu ca ' + obj.tenCa + '.' };
}

/* ================= QUẢN LÝ: TỰ ĐỘNG CHIA CA ================= */

/** Số người cần cho 1 ca/ngày. 0 hoặc chưa cấu hình -> coi như không giới hạn (chỉ 1 người mặc định). */
function soNguoiCanCa_(maCa) {
  const n = getCfgNum_('soNguoiCanCa_' + maCa, 1);
  return n > 0 ? n : Infinity;
}

/** Ngày Thứ Hai (yyyy-MM-dd) của tuần chứa ngày truyền vào — dùng làm mốc đếm công bằng theo tuần. */
function dauTuan_(ngay) {
  const [y, m, d] = String(ngay).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const thu = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() - (thu === 0 ? 6 : thu - 1));
  return dt.toISOString().slice(0, 10);
}

/**
 * Gợi ý chia ca tự động: với mỗi ngày+ca đang có người báo ca chờ duyệt,
 * ưu tiên nhận những người đang có ÍT ca hơn trong tuần đó (đếm trên các ca
 * đã Đã duyệt/Được xếp), đăng ký trước thì được ưu tiên khi bằng nhau.
 * Không ghi gì lên sheet — chỉ trả về phương án để quản lý xem trước.
 */
export function qlGoiYChiaCa_(nv, p) {
  const tu = dstr_(p.tuNgay) || today_();
  const den = dstr_(p.denNgay) || ngayLech_(6);
  const dsCa = mapCa_();
  const nvMap = mapNhanVien_();

  const rows = readAll_(SHEETS.LICH).filter(r => trongKhoang_(r.ngay, tu, den));

  const demTuan = {};
  rows.forEach(r => {
    const tt = String(r.trangThai).trim();
    if (tt !== 'DaDuyet' && tt !== 'DuocXep') return;
    const key = dauTuan_(dstr_(r.ngay)) + '|' + String(r.maNV).trim().toUpperCase();
    demTuan[key] = (demTuan[key] || 0) + 1;
  });

  const nhom = {};
  rows.filter(r => String(r.trangThai).trim() === 'ChoDuyet').forEach(r => {
    const key = dstr_(r.ngay) + '|' + String(r.maCa).trim().toUpperCase();
    (nhom[key] = nhom[key] || []).push(r);
  });

  const canhBaoThieu = [];
  const danhSach = Object.keys(nhom).sort().map(key => {
    const [ngay, maCa] = key.split('|');
    const ca = dsCa[maCa];
    const tuan = dauTuan_(ngay);
    const can = soNguoiCanCa_(maCa);

    const xep = nhom[key].map(r => {
      const maNV = String(r.maNV).trim().toUpperCase();
      const kTuan = tuan + '|' + maNV;
      return { r, maNV, soCaTuan: demTuan[kTuan] || 0 };
    }).sort((a, b) => a.soCaTuan - b.soCaTuan ||
      String(a.r.thoiGianTao || '').localeCompare(String(b.r.thoiGianTao || '')));

    const soChon = can === Infinity ? xep.length : Math.min(can, xep.length);
    const chon = xep.slice(0, soChon);
    const khongChon = xep.slice(soChon);
    chon.forEach(x => { const k = tuan + '|' + x.maNV; demTuan[k] = (demTuan[k] || 0) + 1; });

    if (can !== Infinity && xep.length < can) {
      canhBaoThieu.push(ngay + ' ' + (ca ? ca.tenCa : maCa) + ': mới có ' + xep.length + '/' + can + ' người đăng ký');
    }

    const raGon = x => ({
      id: String(x.r.id), maNV: x.maNV,
      hoTen: String(x.r.hoTen || (nvMap[x.maNV] && nvMap[x.maNV].hoTen) || x.maNV),
      soCaTuan: x.soCaTuan
    });

    return {
      ngay, maCa, tenCa: ca ? ca.tenCa : maCa,
      can: can === Infinity ? null : can,
      soDangKy: xep.length,
      chon: chon.map(raGon), khongChon: khongChon.map(raGon)
    };
  });

  return { tu, den, danhSach, canhBaoThieu };
}

/** Áp dụng phương án chia ca sau khi quản lý xem trước và xác nhận (có thể đã chỉnh tay). */
export function qlApDungChiaCa_(nv, p) {
  const idsChon = Array.isArray(p.idsChon) ? p.idsChon.map(String) : [];
  const idsTuChoi = Array.isArray(p.idsTuChoi) ? p.idsTuChoi.map(String) : [];
  if (!idsChon.length && !idsTuChoi.length) throw new Error('Chưa chọn ca nào để áp dụng.');

  return withLock_(() => {
    const rows = readAll_(SHEETS.LICH);
    let soChon = 0, soTuChoi = 0;

    idsChon.forEach(id => {
      const r = rows.find(x => String(x.id) === id);
      if (!r || String(r.trangThai).trim() !== 'ChoDuyet') return;
      patchRow_(SHEETS.LICH, r._row, { trangThai: 'DaDuyet', nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_() });
      soChon++;
    });
    idsTuChoi.forEach(id => {
      const r = rows.find(x => String(x.id) === id);
      if (!r || String(r.trangThai).trim() !== 'ChoDuyet') return;
      patchRow_(SHEETS.LICH, r._row, {
        trangThai: 'TuChoi', ghiChuQL: 'Ca đã đủ người, thuật toán chia ca tự động không chọn',
        nguoiDuyet: nv.maNV, thoiGianDuyet: nowStamp_()
      });
      soTuChoi++;
    });

    ghiNhatKy_(nv, 'TuDongChiaCa', 'duyet:' + soChon + ' tuchoi:' + soTuChoi);
    return { thongBao: 'Đã áp dụng: duyệt ' + soChon + ' ca, từ chối ' + soTuChoi + ' ca.' };
  });
}

/* ================= QUẢN LÝ: LƯƠNG ================= */

export function qlBangLuong_(nv, p) {
  const r = tinhLuongThang_(p.thang, p.maNV);
  const tong = { soNV: r.danhSach.length, tongGio: 0, tongLuong: 0, tongThuong: 0, tongPhat: 0, soCa: 0 };
  r.danhSach.forEach(x => {
    tong.tongGio += x.tongGio; tong.tongLuong += x.thucNhan;
    tong.tongThuong += x.thuong; tong.tongPhat += x.phat; tong.soCa += x.soCa;
  });
  tong.tongGio = Math.round(tong.tongGio * 10) / 10;
  r.tong = tong;
  return r;
}

export function qlChotLuong_(nv, p) {
  const r = tinhLuongThang_(p.thang);
  const k = khoangThang_(p.thang);

  return withLock_(() => {
    readAll_(SHEETS.BANGLUONG)
      .filter(x => String(x.thang).slice(0, 7) === k.thang)
      .sort((a, b) => b._row - a._row)
      .forEach(x => deleteRow_(SHEETS.BANGLUONG, x._row));

    const stamp = nowStamp_();
    const rows = r.danhSach.map(x => ({
      id: uid_('BL'), thang: k.thang, maNV: x.maNV, hoTen: x.hoTen,
      soCa: x.soCa, tongPhutLam: x.tongPhutLam, tongGio: x.tongGio,
      luongTheoGio: x.luongTheoGio, luongCa: x.luongCa, phuCap: x.phuCap,
      thuong: x.thuong, phat: x.phat, thucNhan: x.thucNhan,
      trangThai: 'DaChot', nguoiChot: nv.maNV, thoiGianChot: stamp
    }));
    appendMany_(SHEETS.BANGLUONG, rows);
    ghiNhatKy_(nv, 'ChotLuong', k.thang + ' — ' + rows.length + ' NV');
    return {
      thongBao: 'Đã chốt lương tháng ' + k.thang + ' cho ' + rows.length +
                ' nhân viên. Xem chi tiết ở sheet BangLuong.'
    };
  });
}

export function qlThuongPhat_(nv, p) {
  const thang = khoangThang_(p.thang).thang;
  const ds = readAll_(SHEETS.THUONGPHAT)
    .filter(r => String(r.thang).slice(0, 7) === thang)
    .filter(r => !p.maNV || String(r.maNV).trim().toUpperCase() === String(p.maNV).trim().toUpperCase())
    .map(r => ({
      id: String(r.id), thang: String(r.thang).slice(0, 7), maNV: String(r.maNV),
      hoTen: String(r.hoTen || ''), loai: String(r.loai || ''), soTien: num_(r.soTien),
      lyDo: String(r.lyDo || ''), nguoiTao: String(r.nguoiTao || ''), thoiGian: String(r.thoiGian || '')
    }))
    .sort((a, b) => b.thoiGian.localeCompare(a.thoiGian));
  return { thang, danhSach: ds };
}

export function qlLuuThuongPhat_(nv, p) {
  const ma = String(p.maNV || '').trim().toUpperCase();
  const nvT = findBy_(SHEETS.NHANVIEN, 'maNV', ma);
  if (!nvT) throw new Error('Chưa chọn nhân viên.');
  const tien = num_(p.soTien);
  if (tien <= 0) throw new Error('Số tiền phải lớn hơn 0.');

  const loai = String(p.loai).trim() === 'Phat' ? 'Phat' : 'Thuong';
  const thang = khoangThang_(p.thang).thang;
  const rec = {
    id: p.id || uid_('TP'), thang, maNV: ma, hoTen: nvT.hoTen,
    loai, soTien: tien, lyDo: String(p.lyDo || ''),
    nguoiTao: nv.maNV, thoiGian: nowStamp_()
  };
  const cu = p.id ? findBy_(SHEETS.THUONGPHAT, 'id', p.id) : null;
  if (cu) writeRow_(SHEETS.THUONGPHAT, cu._row, rec); else appendObj_(SHEETS.THUONGPHAT, rec);
  ghiNhatKy_(nv, 'ThuongPhat', loai + ' ' + ma + ' ' + tien);
  return { thongBao: 'Đã lưu ' + (loai === 'Thuong' ? 'thưởng' : 'phạt') + ' cho ' + nvT.hoTen + '.' };
}

export function qlXoaThuongPhat_(nv, p) {
  const r = findBy_(SHEETS.THUONGPHAT, 'id', p.id);
  if (!r) throw new Error('Không tìm thấy mục này.');
  deleteRow_(SHEETS.THUONGPHAT, r._row);
  ghiNhatKy_(nv, 'XoaThuongPhat', p.id);
  return { thongBao: 'Đã xoá.' };
}

/** Danh sách nhân viên bị phạt trong tháng hiện tại / 30 ngày gần nhất để chạy chữ trên giao diện */
export function dsPhatHienTai_() {
  const thang = thangHienTai_();
  const d30 = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  return readAll_(SHEETS.THUONGPHAT)
    .filter(r => String(r.loai).trim() === 'Phat' &&
      (String(r.thang || '').slice(0, 7) === thang || String(r.thoiGian || '').slice(0, 10) >= d30))
    .sort((a, b) => String(b.thoiGian || '').localeCompare(String(a.thoiGian || '')))
    .map(r => ({
      id: String(r.id),
      maNV: String(r.maNV),
      hoTen: String(r.hoTen || ''),
      soTien: num_(r.soTien),
      lyDo: String(r.lyDo || '').trim(),
      thoiGian: String(r.thoiGian || ''),
      thang: String(r.thang || '').slice(0, 7)
    }));
}

/* ================= QUẢN LÝ: KHO ================= */

export function qlKho_(nv, p) {
  const tu = dstr_(p.tuNgay) || ngayLech_(-7);
  const den = dstr_(p.denNgay) || today_();
  const rows = readAll_(SHEETS.KIEMKHO).filter(r => trongKhoang_(r.ngay, tu, den));

  const dm = {};
  khoDanhMuc_().forEach(h => { dm[h.maHang] = h; });
  const ton = tonGanNhat_();
  const theoHang = {};

  // Phiếu bị từ chối vẫn hiển thị trong danh sách phiếu bên dưới, nhưng không
  // tính vào thống kê hao hụt (quản lý đã xác định dòng đó là sai/không hợp lệ).
  rows.filter(r => String(r.trangThaiDuyet || '').trim() !== 'TuChoi').forEach(r => {
    const ma = String(r.maHang);
    if (!theoHang[ma]) {
      theoHang[ma] = {
        maHang: ma, tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''),
        tongHao: 0, soLanKiem: 0, tonHienTai: ton[ma] ? ton[ma].thucTe : 0,
        nhomHang: dm[ma] ? dm[ma].nhomHang || 'Khác' : 'Khác',
        tonDinhMuc: dm[ma] ? dm[ma].tonDinhMuc : 0, giaVon: dm[ma] ? dm[ma].giaVon : 0,
        giaBan: dm[ma] ? dm[ma].giaBan : 0
      };
    }
    theoHang[ma].tongHao += num_(r.haoHut);
    theoHang[ma].soLanKiem++;
  });

  const thongKe = Object.values(theoHang).map(x => {
    x.tongHao = Math.round(x.tongHao * 1000) / 1000;
    x.tienHao = Math.round(x.tongHao * x.giaVon);
    x.mucBao = mucBao_(x);
    x.duoiDinhMuc = !!trangThaiTon_(x.tonHienTai, x.mucBao);
    return x;
  }).sort((a, b) => b.tienHao - a.tienHao);

  // Thống kê theo nhóm hàng cho biểu đồ donut
  const theoNhom = {};
  thongKe.forEach(x => {
    const nhom = dm[x.maHang] ? dm[x.maHang].nhomHang || 'Khác' : 'Khác';
    theoNhom[nhom] = (theoNhom[nhom] || 0) + x.tienHao;
  });
  const nhomChart = Object.entries(theoNhom)
    .map(([ten, tien]) => ({ ten, tien }))
    .sort((a, b) => b.tien - a.tien);

  // Đếm phiếu chờ duyệt
  const tatCaNX = readAll_(SHEETS.NHAPXUAT);
  const nxTrongKy = tatCaNX.filter(r => trongKhoang_(r.ngay, tu, den));
  nxTrongKy.filter(r => String(r.trangThaiDuyet).trim() === 'DaDuyet').forEach(r => {
    const x = thongKe.find(t => t.maHang === String(r.maHang));
    if (!x) return;
    if (String(r.loai).trim() === 'Xuat') x.tongXuat = lam3_((x.tongXuat || 0) + num_(r.soLuong));
    else x.tongNhap = lam3_((x.tongNhap || 0) + num_(r.soLuong));
  });

  const tatCaKho = readAll_(SHEETS.KIEMKHO);
  const phieuChoDuyet = gomPhieuKho_(
    tatCaKho.filter(r => String(r.trangThaiDuyet || '').trim() === 'ChoDuyet')
  );

  const baoCaoTon = baoCaoTon_(ton);
  const baoCaoThang = baoCaoThangKho_(p.thang);

  // Đếm thống kê tổng
  const soMHDuoiDM = baoCaoTon.canhBao.length;
  const soMHKiem = thongKe.length;

  return {
    tu, den,
    baoCaoTon,
    baoCaoThang,
    phieu: gomPhieuKho_(rows),
    thongKe,
    nhomChart,
    phieuChoDuyet,
    phieuNX: gomPhieuNX_(nxTrongKy),
    phieuNXChoDuyet: gomPhieuNX_(tatCaNX.filter(r => String(r.trangThaiDuyet).trim() === 'ChoDuyet')),
    phieuDem: gomPhieuDem_(readAll_(SHEETS.DEMKHO).filter(r => trongKhoang_(r.ngay, tu, den))),
    phieuDemChoDuyet: gomPhieuDem_(readAll_(SHEETS.DEMKHO).filter(r => String(r.trangThaiDuyet).trim() === 'ChoDuyet')),
    soMHKiem,
    soMHDuoiDM,
    danhMuc: readAll_(SHEETS.HANG).map(r => ({
      maHang: String(r.maHang).trim(), tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''),
      nhomHang: String(r.nhomHang || ''), tonDinhMuc: num_(r.tonDinhMuc), giaVon: num_(r.giaVon),
      giaBan: num_(r.giaBan),
      trangThai: String(r.trangThai || 'HoatDong').trim()
    }))
  };
}

/**
 * Báo cáo tồn của TẤT CẢ món đang dùng: món hết / sắp hết (theo mức báo) và các
 * món chưa có mức báo nào để quản lý đặt.
 */
export function baoCaoTon_(ton) {
  ton = ton || tonGanNhat_();
  const ds = khoDanhMuc_().map(h => {
    const t = ton[h.maHang];
    const tonHienTai = t ? t.thucTe : 0;
    const muc = mucBao_(h);
    return {
      maHang: h.maHang, tenHang: h.tenHang, donVi: h.donVi, nhomHang: h.nhomHang,
      tonHienTai, choNhap: t ? t.choNhap : 0,
      tonDinhMuc: h.tonDinhMuc, mucBao: muc,
      mucTheoTen: !(h.tonDinhMuc > 0) && muc > 0,
      trangThai: trangThaiTon_(tonHienTai, muc)
    };
  });
  const theoTen = (a, b) => a.tenHang.localeCompare(b.tenHang, 'vi');
  return {
    canhBao: ds.filter(x => x.trangThai)
      .sort((a, b) => (a.trangThai === 'Het' ? 0 : 1) - (b.trangThai === 'Het' ? 0 : 1) || theoTen(a, b)),
    chuaCoMuc: ds.filter(x => !(x.mucBao > 0)).sort(theoTen),
    tongSo: ds.length
  };
}

/**
 * Nhập và dùng nguyên liệu trong một tháng, theo từng món:
 *  - Nhập = phiếu nhập kho ĐÃ DUYỆT trong tháng (tiền theo thành tiền của phiếu)
 *           + số "nhập thêm" ghi trên phiếu kiểm kho (tiền theo giá vốn).
 *  - Dùng = tồn đầu tháng + nhập − tồn cuối tháng (gồm cả xuất kho và hao hụt).
 *    Tiền dùng tính theo giá nhập bình quân trong tháng, chưa có thì theo giá vốn.
 */
export function baoCaoThangKho_(thang) {
  const k = khoangThang_(thang || thangHienTai_());
  const dauThang = tonGanNhat_(k.tu + ' 00:00:00');
  const cuoiThang = tonGanNhat_(k.den + ' 24:00:00');   // sau mọi giờ của ngày cuối tháng

  const dm = {};
  readAll_(SHEETS.HANG).forEach(r => {
    const ma = String(r.maHang).trim();
    dm[ma] = { tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''),
               nhomHang: String(r.nhomHang || 'Khác'), giaVon: num_(r.giaVon),
               dangDung: String(r.trangThai || 'HoatDong').trim() === 'HoatDong' };
  });
  const map = {};
  const lay = (ma, r) => map[ma] || (map[ma] = {
    maHang: ma, tenHang: dm[ma] ? dm[ma].tenHang : String((r && r.tenHang) || ma),
    donVi: dm[ma] ? dm[ma].donVi : String((r && r.donVi) || ''),
    nhomHang: dm[ma] ? dm[ma].nhomHang : 'Khác', giaVon: dm[ma] ? dm[ma].giaVon : 0,
    slNhap: 0, tienNhap: 0
  });

  readAll_(SHEETS.NHAPXUAT).forEach(r => {
    if (String(r.loai).trim() !== 'Nhap' || String(r.trangThaiDuyet).trim() !== 'DaDuyet') return;
    if (!trongKhoang_(r.ngay, k.tu, k.den)) return;
    const x = lay(String(r.maHang).trim(), r);
    x.slNhap = lam3_(x.slNhap + num_(r.soLuong));
    x.tienNhap += num_(r.thanhTien);
  });
  readAll_(SHEETS.KIEMKHO).forEach(r => {
    const tt = String(r.trangThaiDuyet || '').trim();
    if ((tt && tt !== 'DaDuyet') || !num_(r.nhapThem) || !trongKhoang_(r.ngay, k.tu, k.den)) return;
    const x = lay(String(r.maHang).trim(), r);
    x.slNhap = lam3_(x.slNhap + num_(r.nhapThem));
    x.tienNhap += Math.round(num_(r.nhapThem) * x.giaVon);
  });

  // Món có tồn đầu/cuối tháng cũng phải có mặt để tính lượng dùng
  Object.keys(dauThang).concat(Object.keys(cuoiThang)).forEach(ma => { if (dm[ma]) lay(ma); });

  const ds = Object.values(map).map(x => {
    const dau = dauThang[x.maHang] ? dauThang[x.maHang].thucTe : 0;
    const cuoi = cuoiThang[x.maHang] ? cuoiThang[x.maHang].thucTe : 0;
    const dung = lam3_(dau + x.slNhap - cuoi);
    const donGia = x.slNhap > 0 && x.tienNhap > 0 ? x.tienNhap / x.slNhap : x.giaVon;
    return Object.assign(x, {
      tonDau: dau, tonCuoi: cuoi, slDung: dung,
      donGiaDung: Math.round(donGia), tienDung: Math.round(dung * donGia)
    });
  }).filter(x => x.slNhap || x.slDung)
    .sort((a, b) => b.tienDung - a.tienDung || b.tienNhap - a.tienNhap || a.tenHang.localeCompare(b.tenHang, 'vi'));

  return {
    thang: k.thang, tu: k.tu, den: k.den,
    tongTienNhap: ds.reduce((s, x) => s + x.tienNhap, 0),
    tongTienDung: ds.reduce((s, x) => s + x.tienDung, 0),
    ds
  };
}

/** Quản lý đặt nhanh mức báo sắp hết (tonDinhMuc) cho nhiều món một lúc. */
export function qlLuuMucBao_(nv, p) {
  const items = Array.isArray(p.items) ? p.items : [];
  const hang = {};
  readAll_(SHEETS.HANG).forEach(r => { hang[String(r.maHang).trim()] = r; });
  const sua = [];
  items.forEach(it => {
    const r = hang[String(it.maHang || '').trim()];
    if (!r || it.muc === '' || it.muc === null || it.muc === undefined) return;
    const muc = Math.abs(num_(it.muc));
    if (num_(r.tonDinhMuc) === muc) return;
    sua.push({ r, muc });
  });
  if (!sua.length) throw new Error('Chưa điền mức báo cho món nào.');
  withLock_(() => sua.forEach(({ r, muc }) => patchRow_(SHEETS.HANG, r._row, { tonDinhMuc: muc })));
  ghiNhatKy_(nv, 'LuuMucBao', sua.map(x => String(x.r.maHang) + '=' + x.muc).join(', '));
  return { thongBao: 'Đã lưu mức báo cho ' + sua.length + ' món.' };
}

export function qlLuuHang_(nv, p) {
  if (!String(p.tenHang || '').trim()) throw new Error('Chưa nhập tên hàng.');
  let ma = String(p.maHang || '').trim().toUpperCase();
  if (!ma) {
    // Tự tạo mã từ tên hàng
    const daDung = new Set();
    readAll_(SHEETS.HANG).forEach(r => daDung.add(String(r.maHang).trim().toUpperCase()));
    ma = taoMaHangTuTen_(String(p.tenHang).trim(), daDung);
  } else if (!/^[A-Z0-9_-]{2,20}$/.test(ma)) {
    throw new Error('Mã hàng chỉ gồm chữ/số, 2–20 ký tự (vd: H013).');
  }

  const cu = findBy_(SHEETS.HANG, 'maHang', ma);
  const obj = {
    maHang: ma, tenHang: String(p.tenHang).trim(), donVi: String(p.donVi || '').trim(),
    nhomHang: String(p.nhomHang || 'Khác').trim(), tonDinhMuc: num_(p.tonDinhMuc),
    giaVon: num_(p.giaVon),
    giaBan: (p.giaBan === '' || p.giaBan === undefined || p.giaBan === null) && cu ? num_(cu.giaBan) : num_(p.giaBan),
    trangThai: String(p.trangThai || 'HoatDong').trim()
  };
  if (cu) writeRow_(SHEETS.HANG, cu._row, obj); else appendObj_(SHEETS.HANG, obj);
  ghiNhatKy_(nv, 'LuuHang', ma);
  return { thongBao: 'Đã lưu mặt hàng ' + obj.tenHang + '.' };
}

/** Các mặt hàng có dữ liệu kho (kiểm kho / nhập xuất) nhưng không còn dòng nào
 *  trong danh mục hàng — thường do bị xoá nhầm. Trả về mã/tên/đơn vị cũ. */
export function hangThieuTrongDanhMuc_() {
  const coTrongDM = new Set(), tenTrongDM = new Set();
  readAll_(SHEETS.HANG).forEach(r => {
    coTrongDM.add(String(r.maHang).trim().toUpperCase());
    tenTrongDM.add(chuanHoaTenHang_(r.tenHang));
  });
  const map = {};
  const them = r => {
    const ma = String(r.maHang || '').trim().toUpperCase();
    if (!ma || coTrongDM.has(ma) || tenTrongDM.has(chuanHoaTenHang_(r.tenHang))) return;
    const stamp = String(r.thoiGian || '');
    if (!map[ma] || stamp > map[ma].stamp) {
      map[ma] = { maHang: ma, tenHang: String(r.tenHang || ''), donVi: String(r.donVi || ''), stamp };
    }
  };
  readAll_(SHEETS.KIEMKHO).forEach(r => { if (String(r.trangThaiDuyet || '').trim() !== 'TuChoi') them(r); });
  readAll_(SHEETS.NHAPXUAT).forEach(them);
  return Object.values(map).sort((a, b) => a.tenHang.localeCompare(b.tenHang, 'vi'));
}

/** Quản lý: xem / khôi phục các món còn thiếu trong danh mục, giữ nguyên mã cũ. */
export function qlKhoiPhucHang_(nv, p) {
  const ds = hangThieuTrongDanhMuc_();
  if (!p.xacNhan) return { ds: ds.map(x => ({ maHang: x.maHang, tenHang: x.tenHang, donVi: x.donVi })) };
  if (!ds.length) throw new Error('Danh mục đã đủ món, không có gì để khôi phục.');
  withLock_(() => appendMany_(SHEETS.HANG, ds.map(x => ({
    maHang: x.maHang, tenHang: x.tenHang, donVi: x.donVi,
    nhomHang: 'Nhập từ Excel', tonDinhMuc: 0, giaVon: 0, giaBan: 0, trangThai: 'HoatDong'
  }))));
  ghiNhatKy_(nv, 'KhoiPhucHang', ds.map(x => x.maHang).join(','));
  return { thongBao: 'Đã khôi phục ' + ds.length + ' mặt hàng: ' + ds.map(x => x.tenHang).join(', ') + '.' };
}

/** Xoá hẳn 1 mặt hàng khỏi danh mục. Lịch sử kiểm kho cũ vẫn giữ nguyên
 *  (mỗi dòng kiểm kho tự lưu sẵn tên hàng/đơn vị của nó, không tra cứu ngược
 *  lại danh mục), nên xoá mặt hàng không làm mất báo cáo hao hụt trong quá khứ. */
export function qlXoaHang_(nv, p) {
  const ma = String(p.maHang || '').trim().toUpperCase();
  const r = findBy_(SHEETS.HANG, 'maHang', ma);
  if (!r) throw new Error('Không tìm thấy mặt hàng.');
  const soLanKiem = readAll_(SHEETS.KIEMKHO).filter(x => String(x.maHang).trim().toUpperCase() === ma).length;
  deleteRow_(SHEETS.HANG, r._row);
  ghiNhatKy_(nv, 'XoaHang', ma + ' (' + r.tenHang + ')');
  return {
    thongBao: 'Đã xoá mặt hàng ' + r.tenHang + '.' +
      (soLanKiem ? ' Lịch sử ' + soLanKiem + ' lần kiểm kho cũ của món này vẫn được giữ nguyên.' : '')
  };
}

/* ================= QUẢN LÝ: GIAO CA & CÀI ĐẶT ================= */

export function qlGiaoCa_(nv, p) {
  const r = gcDanhSach_(nv, p);
  const tong = { soBienBan: r.danhSach.length, doanhThu: 0, chenhLech: 0, tienMat: 0, chuyenKhoan: 0, soHoaDon: 0 };
  r.danhSach.forEach(x => {
    tong.doanhThu += x.tongDoanhThu; tong.chenhLech += x.chenhLech;
    tong.tienMat += x.tienMatCuoiCa; tong.chuyenKhoan += x.tienChuyenKhoan;
    tong.soHoaDon += x.soHoaDon;
  });
  r.tong = tong;
  return r;
}

export function qlDocCaiDat_() {
  return {
    caiDat: readAll_(SHEETS.CAIDAT).map(r => ({
      key: String(r.key).trim(),
      value: String(r.value == null ? '' : r.value),
      moTa: String(r.moTa || '')
    })),
    linkSheet: 'https://docs.google.com/spreadsheets/d/' + (process.env.GOOGLE_SHEET_ID || '') + '/edit',
    dsCa: readAll_(SHEETS.CA).map(r => {
      const ma = String(r.maCa).trim();
      const can = getCfgNum_('soNguoiCanCa_' + ma, 1);
      return {
        maCa: ma, tenCa: String(r.tenCa || ''),
        gioBatDau: tstr_(r.gioBatDau), gioKetThuc: tstr_(r.gioKetThuc),
        soPhutNghi: num_(r.soPhutNghi), soNguoiCan: can > 0 ? can : 0,
        trangThai: String(r.trangThai || 'HoatDong').trim(), ghiChu: String(r.ghiChu || '')
      };
    })
  };
}

export function qlLuuCaiDat_(nv, p) {
  const data = p.caiDat || {};
  const n = setCfgNhieu_(data);
  ghiNhatKy_(nv, 'LuuCaiDat', Object.keys(data).join(','));
  return { thongBao: 'Đã lưu ' + n + ' cài đặt.', cauHinh: cauHinhChoClient_() };
}

/* Dùng lại từ auth để router gọi được qua một chỗ */
export { doiPin_, hoSoCongKhai_, cauHinhChoClient_, batBuocQuanLy_ };

import React, { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { pick, types, isErrorWithCode, errorCodes } from '@react-native-documents/picker';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, RefreshCw, Upload, XCircle } from 'lucide-react-native';
import AppText from '../components/AppText';
import { radius, useTheme } from '../theme';
import { fs, fw, lh } from '../theme/typography';
import { API_URL } from '../config';
import { fetchTemplateLink, uploadMenuSheet } from '../api/restaurant';
import { useRestaurant } from '../context/RestaurantContext';
import { useVocab } from '../utils/vertical';

const MAX_BYTES = 5 * 1024 * 1024; // the server's upload limit is larger; a menu sheet is a few hundred KB at most
const sizeLabel = n => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const errText = e => (e?.status === 0 ? 'No internet connection. Check it and try again.' : e?.message || 'Something went wrong. Please try again.');

/**
 * Menu from a sheet (Food dishes or QC products). 1) download the sample, which already lists the current menu, 2) edit it in
 * Excel / Google Sheets, 3) pick the file and upload. The server checks every row first and saves all of them or none.
 */
export default function BulkUploadScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const V = useVocab();
  const { reloadMenu } = useRestaurant();
  const thing = V.isQc ? 'product' : 'dish';
  const things = V.isQc ? 'products' : 'dishes';
  const [linkBusy, setLinkBusy] = useState(''); // '' | 'xlsx' | 'csv'
  const [file, setFile] = useState(null); // { uri, name, type, size }
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null); // the server's answer
  const [error, setError] = useState('');
  const busy = useRef(false);

  const download = async format => {
    if (linkBusy) return;
    setLinkBusy(format);
    setError('');
    try {
      const d = await fetchTemplateLink(format);
      await Linking.openURL(`${API_URL}${d.path}`); // the browser saves it in Downloads
    } catch (e) {
      setError(errText(e));
    } finally {
      setLinkBusy('');
    }
  };

  const choose = async () => {
    setError('');
    try {
      const [f] = await pick({ type: [types.xlsx, ...types.csv, types.plainText, 'application/octet-stream'] });
      if (!f) return;
      const name = f.name || '';
      if (!/\.(xlsx|csv)$/i.test(name)) { setError('Choose an Excel (.xlsx) or CSV (.csv) file.'); return; }
      if (f.size && f.size > MAX_BYTES) { setError(`This file is ${sizeLabel(f.size)}. A menu sheet must be under 5 MB.`); return; }
      setFile({ uri: f.uri, name, type: f.type || (name.toLowerCase().endsWith('.csv') ? 'text/csv' : types.xlsx), size: f.size || 0 });
      setResult(null);
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return; // closed the picker
      setError('Could not open that file. Try another one.');
    }
  };

  const upload = async () => {
    if (!file || busy.current) return; // a double tap uploads once
    busy.current = true;
    setUploading(true);
    setError('');
    try {
      const r = await uploadMenuSheet(file);
      setResult(r || null);
      if (r?.applied) { setFile(null); reloadMenu?.(); }
    } catch (e) {
      setError(errText(e));
    } finally {
      busy.current = false;
      setUploading(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
      {/* 1. sample */}
      <View style={styles.card}>
        <View style={styles.stepRow}>
          <View style={styles.stepNo}><AppText style={styles.stepNoText}>1</AppText></View>
          <View style={{ flex: 1 }}>
            <AppText style={styles.title}>Download the sample sheet</AppText>
            <AppText style={styles.sub}>{`It already lists your current ${things}. Edit a row to change a ${thing}, add a row for a new one.`}</AppText>
          </View>
        </View>
        <View style={styles.btnPair}>
          <TouchableOpacity style={[styles.outlineBtn, { flex: 1 }]} onPress={() => download('xlsx')} disabled={!!linkBusy} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Download Excel sample">
            {linkBusy === 'xlsx' ? <ActivityIndicator color={colors.primary} size="small" /> : <Download color={colors.primary} size={18} />}
            <AppText style={styles.outlineBtnText}>Excel</AppText>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.outlineBtn, { flex: 1 }]} onPress={() => download('csv')} disabled={!!linkBusy} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Download CSV sample">
            {linkBusy === 'csv' ? <ActivityIndicator color={colors.primary} size="small" /> : <Download color={colors.primary} size={18} />}
            <AppText style={styles.outlineBtnText}>CSV</AppText>
          </TouchableOpacity>
        </View>
        <AppText style={styles.hint}>Opens in your browser and saves to Downloads. The link works for 10 minutes.</AppText>
      </View>

      {/* 2 + 3. pick and upload */}
      <View style={[styles.card, { marginTop: 14 }]}>
        <View style={styles.stepRow}>
          <View style={styles.stepNo}><AppText style={styles.stepNoText}>2</AppText></View>
          <View style={{ flex: 1 }}>
            <AppText style={styles.title}>Upload the filled sheet</AppText>
            <AppText style={styles.sub}>{`Every row is checked first. If any row has a problem, nothing is saved and you see which rows to fix. New ${things} wait for admin approval.`}</AppText>
          </View>
        </View>

        <TouchableOpacity style={styles.fileBox} onPress={choose} disabled={uploading} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={file ? `Selected file ${file.name}. Choose another` : 'Choose a file'}>
          <FileSpreadsheet color={file ? colors.success : colors.textMuted} size={26} />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={styles.fileName} numberOfLines={1}>{file ? file.name : 'Choose a .xlsx or .csv file'}</AppText>
            <AppText style={styles.fileMeta}>{file ? `${file.size ? sizeLabel(file.size) : ''}${file.size ? ' · ' : ''}Tap to choose another` : 'From Downloads, Drive, WhatsApp or email'}</AppText>
          </View>
        </TouchableOpacity>

        {error ? (
          <View style={styles.errorRow} accessibilityLiveRegion="polite">
            <AlertTriangle color={colors.danger} size={16} />
            <AppText style={styles.errorText}>{error}</AppText>
          </View>
        ) : null}

        <TouchableOpacity style={[styles.primaryBtn, (!file || uploading) && { opacity: 0.6 }]} onPress={upload} disabled={!file || uploading} activeOpacity={0.85} accessibilityRole="button">
          <View style={styles.btnRow}>
            {uploading ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Upload color="#FFFFFF" size={18} />}
            <AppText style={styles.primaryBtnText}>{uploading ? 'Checking and uploading...' : 'Upload menu'}</AppText>
          </View>
        </TouchableOpacity>
      </View>

      {result ? <ResultCard r={result} styles={styles} colors={colors} thing={thing} onRetry={choose} /> : null}
    </ScrollView>
  );
}

function ResultCard({ r, styles, colors, thing, onRetry }) {
  const errors = Array.isArray(r.errors) ? r.errors : [];
  const warnings = Array.isArray(r.warnings) ? r.warnings : [];
  if (r.applied) {
    return (
      <View style={[styles.card, { marginTop: 14, borderColor: colors.success }]} accessibilityLiveRegion="polite">
        <View style={styles.stepRow}>
          <CheckCircle2 color={colors.success} size={26} />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <AppText style={styles.title}>Menu uploaded</AppText>
            <AppText style={styles.sub}>
              {`${r.created || 0} new ${r.created === 1 ? thing : thing === 'dish' ? 'dishes' : 'products'} added, ${r.updated || 0} updated${r.categoriesCreated ? `, ${r.categoriesCreated} new categor${r.categoriesCreated === 1 ? 'y' : 'ies'}` : ''}. New ones show to customers after admin approval.`}
            </AppText>
          </View>
        </View>
        {warnings.length ? <AppText style={[styles.sectionLabel, { marginTop: 12 }]}>Notes</AppText> : null}
        {warnings.slice(0, 20).map((w, i) => (
          <AppText key={i} style={styles.rowText}>{typeof w === 'string' ? w : `Row ${w.row}${w.name ? ` (${w.name})` : ''}: ${w.warning || w.message || w.error || ''}`}</AppText>
        ))}
      </View>
    );
  }
  return (
    <View style={[styles.card, { marginTop: 14, borderColor: colors.danger }]} accessibilityLiveRegion="polite">
      <View style={styles.stepRow}>
        <XCircle color={colors.danger} size={26} />
        <View style={{ flex: 1, marginLeft: 12 }}>
          <AppText style={styles.title}>Nothing was saved</AppText>
          <AppText style={styles.sub}>{`${errors.length} ${errors.length === 1 ? 'row needs fixing. Correct it' : 'rows need fixing. Correct them'} in the sheet and upload it again.`}</AppText>
        </View>
      </View>
      <View style={{ marginTop: 10 }}>
        {errors.slice(0, 50).map((e, i) => (
          <View key={i} style={styles.errLine}>
            <AppText style={styles.errRowNo}>{e.row === 'N/A' ? 'All' : `Row ${e.row}`}</AppText>
            <AppText style={styles.rowText}>{`${e.name ? `${e.name}: ` : ''}${e.error}`}</AppText>
          </View>
        ))}
        {errors.length > 50 ? <AppText style={styles.hint}>{`and ${errors.length - 50} more`}</AppText> : null}
      </View>
      <TouchableOpacity style={[styles.outlineBtn, { marginTop: 12 }]} onPress={onRetry} activeOpacity={0.8} accessibilityRole="button">
        <RefreshCw color={colors.primary} size={16} />
        <AppText style={styles.outlineBtnText}>Choose the fixed file</AppText>
      </TouchableOpacity>
    </View>
  );
}

const createStyles = colors => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 16, paddingTop: 14 },
  card: { backgroundColor: colors.surface, padding: 18, borderRadius: radius.md, borderWidth: 1, borderColor: colors.cardBorder },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start' },
  stepNo: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  stepNoText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.bold },
  title: { color: colors.text, fontSize: fs.section, fontWeight: fw.semibold, lineHeight: lh.section },
  sub: { color: colors.textSecondary, fontSize: fs.secondary, marginTop: 4, lineHeight: lh.secondary },
  btnPair: { flexDirection: 'row', gap: 10, marginTop: 14 },
  outlineBtn: { minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 14 },
  outlineBtnText: { color: colors.primary, fontSize: fs.body, fontWeight: fw.semibold },
  hint: { color: colors.textMuted, fontSize: fs.label, marginTop: 8, lineHeight: lh.label },
  fileBox: { flexDirection: 'row', alignItems: 'center', minHeight: 64, marginTop: 14, padding: 14, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.cardBorder, backgroundColor: colors.cardBg },
  fileName: { color: colors.text, fontSize: fs.cardTitle, fontWeight: fw.semibold },
  fileMeta: { color: colors.textMuted, fontSize: fs.label, marginTop: 2 },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 12 },
  errorText: { flex: 1, color: colors.danger, fontSize: fs.secondary, lineHeight: lh.secondary },
  primaryBtn: { backgroundColor: colors.primary, minHeight: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', marginTop: 14 },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  primaryBtnText: { color: '#FFFFFF', fontSize: fs.cardTitle, fontWeight: fw.semibold },
  sectionLabel: { color: colors.textSecondary, fontSize: fs.label, fontWeight: fw.semibold, marginBottom: 4 },
  errLine: { flexDirection: 'row', gap: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.cardBorder },
  errRowNo: { color: colors.danger, fontSize: fs.secondary, fontWeight: fw.semibold, minWidth: 52 },
  rowText: { flex: 1, color: colors.text, fontSize: fs.secondary, lineHeight: lh.secondary },
});

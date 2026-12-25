/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import {
  ClientImportPreview,
  downloadClientImportTemplate,
  parseClientImportFile,
} from '../utils/clientImport';
import {
  Upload,
  FileSpreadsheet,
  Download,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  X,
  Loader2,
  RotateCcw,
} from 'lucide-react';

interface ClientImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (result: { imported: number; skipped: number }) => void;
}

export const ClientImportModal: React.FC<ClientImportModalProps> = ({
  isOpen,
  onClose,
  onImported,
}) => {
  const { clients, importClients } = useApp();
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [preview, setPreview] = useState<ClientImportPreview | null>(null);
  const [previewTab, setPreviewTab] = useState<'valid' | 'duplicates' | 'invalid'>('valid');

  if (!isOpen) return null;

  const translateError = (code: string): string => {
    switch (code) {
      case 'unsupported_format':
        return t('clients.import.errFormat');
      case 'file_too_large':
        return t('clients.import.errSize');
      case 'empty_file':
        return t('clients.import.errEmpty');
      case 'too_many_rows':
        return t('clients.import.errTooManyRows');
      default:
        return t('clients.import.errParse');
    }
  };

  const translateReason = (reason?: string): string => {
    switch (reason) {
      case 'missing_name':
        return t('clients.import.reasonMissingName');
      case 'invalid_email':
        return t('clients.import.reasonInvalidEmail');
      case 'duplicate_name_existing':
        return t('clients.import.reasonDupNameDb');
      case 'duplicate_ice_existing':
        return t('clients.import.reasonDupIceDb');
      case 'duplicate_name_file':
        return t('clients.import.reasonDupNameFile');
      case 'duplicate_ice_file':
        return t('clients.import.reasonDupIceFile');
      default:
        return '';
    }
  };

  const resetState = () => {
    setFileName(null);
    setErrorCode(null);
    setServerError(null);
    setPreview(null);
    setPreviewTab('valid');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const processFile = async (file: File) => {
    setErrorCode(null);
    setPreview(null);
    setFileName(file.name);
    setParsing(true);
    try {
      const result = await parseClientImportFile(file, clients);
      if (result.error || !result.preview) {
        setErrorCode(result.error || 'parse_error');
        return;
      }
      setPreview(result.preview);
      if (result.preview.valid.length > 0) setPreviewTab('valid');
      else if (result.preview.duplicates.length > 0) setPreviewTab('duplicates');
      else setPreviewTab('invalid');
    } finally {
      setParsing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void processFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processFile(file);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || preview.valid.length === 0 || importing) return;
    setServerError(null);
    setImporting(true);
    try {
      const res = await importClients(preview.valid.map((r) => r.data));
      if (!res.success) {
        setServerError(res.error || t('clients.import.errParse'));
        return;
      }
      onImported({ imported: res.imported, skipped: res.skipped + preview.duplicates.length });
      resetState();
      onClose();
    } finally {
      setImporting(false);
    }
  };

  const activeRows = preview
    ? previewTab === 'valid'
      ? preview.valid
      : previewTab === 'duplicates'
      ? preview.duplicates
      : preview.invalid
    : [];

  return (
    <div className="ios-sheet-backdrop fixed inset-0 flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
      <div className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-[#0B1733] px-5 py-4 text-[#F4F8FD] flex items-center justify-between gap-3 border-b border-[#1E3566] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-[13px] bg-[#132550] border border-[#38BDF8]/40 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5 text-[#7DD3FC]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold truncate">{t('clients.import.modalTitle')}</h3>
              <p className="text-[11px] text-[#9DB3D8] truncate">{t('clients.import.modalSubtitle')}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            aria-label={t('common.close')}
            className="w-8 h-8 rounded-full bg-[#132550] hover:bg-[#1B336B] flex items-center justify-center text-[#9DB3D8] hover:text-[#F4F8FD] transition-all active:scale-[0.93] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 text-xs">
          {/* Template download bar */}
          <div className="ios-well p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="font-semibold text-[#0D1B38]">{t('clients.import.templateTitle')}</div>
              <div className="text-[11px] text-[#546A8E]">{t('clients.import.templateHint')}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => downloadClientImportTemplate('xlsx')}
                className="ios-btn-secondary px-3 py-1.5 text-[11px] font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[#0284C7]" />
                <span>Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() => downloadClientImportTemplate('csv')}
                className="ios-btn-secondary px-3 py-1.5 text-[11px] font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[#0284C7]" />
                <span>CSV (.csv)</span>
              </button>
            </div>
          </div>

          {/* Dropzone */}
          {!preview && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-[20px] p-8 sm:p-10 text-center cursor-pointer transition-all space-y-3 ${
                isDragging
                  ? 'border-[#0284C7] bg-[#DFF0FC]/70'
                  : 'border-[#B8CAE2] bg-[#EDF3FA]/65 hover:border-[#0284C7] hover:bg-[#E7F0FA]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                onChange={handleFileChange}
                className="hidden"
              />
              {parsing ? (
                <div className="flex flex-col items-center gap-2 text-[#0284C7]">
                  <Loader2 className="w-8 h-8 animate-spin" />
                  <span className="font-semibold">{t('clients.import.parsing')}</span>
                </div>
              ) : (
                <>
                  <div className="w-12 h-12 rounded-2xl bg-[#DFF0FC] text-[#0284C7] flex items-center justify-center mx-auto border border-[#A5D3F3]">
                    <Upload className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <p className="font-bold text-[#0D1B38] text-sm">
                      {t('clients.import.dropPrompt')}
                    </p>
                    <p className="text-[11px] text-[#546A8E]">
                      {t('clients.import.acceptedFormats')}
                    </p>
                  </div>
                </>
              )}
            </div>
          )}

          {(errorCode || serverError) && (
            <div className="p-3.5 bg-[#FCE8EC] border border-[#F3BCC8] text-[#9F1239] rounded-[14px] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="font-medium">{serverError || (errorCode ? translateError(errorCode) : '')}</span>
            </div>
          )}

          {/* Preview & Validation Breakdown */}
          {preview && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-[11px] text-[#3B4F73] bg-[#E6EEF8] px-3 py-1.5 rounded-lg border border-[#CFDDED] truncate max-w-full">
                  {fileName}
                </div>
                <button
                  type="button"
                  onClick={resetState}
                  className="ios-btn-secondary px-3 py-1.5 text-[11px] font-semibold flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t('clients.import.changeFile')}</span>
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
                <div className="p-3 rounded-[16px] bg-[#DCF4E8] border border-[#A7DFC3]">
                  <div className="text-[11px] text-[#0E6245] font-medium flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('clients.import.validCount')}</span>
                  </div>
                  <div className="text-xl font-bold font-mono text-[#0E6245] mt-0.5">
                    {preview.valid.length}
                  </div>
                </div>

                <div className="p-3 rounded-[16px] bg-[#FEF3D6] border border-[#F2D388]">
                  <div className="text-[11px] text-[#8F5600] font-medium flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('clients.import.duplicateCount')}</span>
                  </div>
                  <div className="text-xl font-bold font-mono text-[#8F5600] mt-0.5">
                    {preview.duplicates.length}
                  </div>
                </div>

                <div className="p-3 rounded-[16px] bg-[#FCE8EC] border border-[#F3BCC8]">
                  <div className="text-[11px] text-[#9F1239] font-medium flex items-center gap-1">
                    <XCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('clients.import.invalidCount')}</span>
                  </div>
                  <div className="text-xl font-bold font-mono text-[#9F1239] mt-0.5">
                    {preview.invalid.length}
                  </div>
                </div>
              </div>

              <div className="ios-segmented flex items-center gap-1 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setPreviewTab('valid')}
                  className={`flex-1 py-1.5 px-2 rounded-[9px] transition-all ${
                    previewTab === 'valid' ? 'ios-segmented-active' : 'text-[#4B6187]'
                  }`}
                >
                  {t('clients.import.validCount')} ({preview.valid.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab('duplicates')}
                  className={`flex-1 py-1.5 px-2 rounded-[9px] transition-all ${
                    previewTab === 'duplicates' ? 'ios-segmented-active' : 'text-[#4B6187]'
                  }`}
                >
                  {t('clients.import.duplicateCount')} ({preview.duplicates.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab('invalid')}
                  className={`flex-1 py-1.5 px-2 rounded-[9px] transition-all ${
                    previewTab === 'invalid' ? 'ios-segmented-active' : 'text-[#4B6187]'
                  }`}
                >
                  {t('clients.import.invalidCount')} ({preview.invalid.length})
                </button>
              </div>

              <div className="ios-card overflow-hidden">
                <div className="overflow-x-auto max-h-64">
                  <table className="w-full text-start text-[11px]">
                    <thead className="bg-[#E6EEF8] text-[#3B4F73] font-semibold border-b border-[#CFDDED] sticky top-0">
                      <tr>
                        <th className="py-2 px-3 text-start">#</th>
                        <th className="py-2 px-3 text-start">{t('clients.field.company')}</th>
                        <th className="py-2 px-3 text-start">ICE</th>
                        <th className="py-2 px-3 text-start">Email</th>
                        <th className="py-2 px-3 text-start">{t('clients.field.city')}</th>
                        {previewTab !== 'valid' && (
                          <th className="py-2 px-3 text-start">{t('clients.import.reasonCol')}</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE6F3]">
                      {activeRows.map((row) => (
                        <tr key={`${previewTab}-${row.rowNumber}`} className="hover:bg-[#E7F0FA]/60">
                          <td className="py-2 px-3 font-mono text-[#546A8E]">{row.rowNumber}</td>
                          <td className="py-2 px-3 font-semibold text-[#0D1B38]">
                            {row.data.raison_sociale || '—'}
                          </td>
                          <td className="py-2 px-3 font-mono text-[#3C5073]">{row.data.ice || '—'}</td>
                          <td className="py-2 px-3 text-[#3C5073]">{row.data.email || '—'}</td>
                          <td className="py-2 px-3 text-[#3C5073]">{row.data.ville || '—'}</td>
                          {previewTab !== 'valid' && (
                            <td className="py-2 px-3 text-[#9F1239] font-medium">
                              {translateReason(row.reason)}
                            </td>
                          )}
                        </tr>
                      ))}
                      {activeRows.length === 0 && (
                        <tr>
                          <td
                            colSpan={previewTab !== 'valid' ? 6 : 5}
                            className="py-8 text-center text-[#546A8E]"
                          >
                            {t('clients.import.noRowsInTab')}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-[#E6EEF8] px-4 sm:px-5 py-3 border-t border-[#CFDDED] flex items-center justify-end gap-2 shrink-0 text-xs">
          <button
            type="button"
            onClick={handleClose}
            className="ios-btn-secondary px-4 py-2 min-h-[38px]"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={!preview || preview.valid.length === 0 || importing}
            onClick={() => void handleConfirmImport()}
            className="ios-btn-primary px-4 py-2 min-h-[38px] flex items-center gap-1.5 disabled:opacity-50"
          >
            {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span>
              {t('clients.import.confirmBtn', { count: preview?.valid.length || 0 })}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

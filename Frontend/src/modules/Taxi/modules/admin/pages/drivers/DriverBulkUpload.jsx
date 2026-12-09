import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Download,
  FileText,
  RefreshCw,
  UploadCloud,
  X,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { adminService } from '../../services/adminService';
import { DRIVER_IMPORT_COLUMNS, parseDriverImportFile, validateDriverImportFile } from './driverImportSchema';

const formatFileSize = (size = 0) => `${(size / (1024 * 1024)).toFixed(2)} MB`;

// One file is one import: the key ties a file to the result of its last import.
const fileKey = (file) => `${file.name}-${file.lastModified}-${file.size}`;

const DriverBulkUpload = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [dragActive, setDragActive] = useState(false);
  const [files, setFiles] = useState(() => {
    const incomingFile = location.state?.selectedFile;
    return incomingFile ? [incomingFile] : [];
  });
  const [error, setError] = useState('');
  const [replaceIndex, setReplaceIndex] = useState(null);
  const [importingIndex, setImportingIndex] = useState(null);
  const [results, setResults] = useState({});
  const fileInputRef = useRef(null);

  useEffect(() => {
    const incomingFile = location.state?.selectedFile;
    if (!incomingFile) return;

    navigate(location.pathname, { replace: true, state: null });
  }, [location.pathname, location.state, navigate]);

  const addFiles = async (selectedFiles = []) => {
    const nextFiles = Array.from(selectedFiles);
    if (!nextFiles.length) return;

    const validatedFiles = [];
    for (const file of nextFiles) {
      const validation = await validateDriverImportFile(file);
      if (!validation.valid) {
        setError(validation.message);
        return;
      }
      validatedFiles.push(file);
    }

    setError('');

    if (replaceIndex !== null) {
      setFiles((current) =>
        current.map((currentFile, index) => (index === replaceIndex ? validatedFiles[0] : currentFile)),
      );
      setReplaceIndex(null);
      return;
    }

    setFiles((current) => [...current, ...validatedFiles]);
  };

  const handleDrag = (event) => {
    event.preventDefault();
    event.stopPropagation();

    if (event.type === 'dragenter' || event.type === 'dragover') {
      setDragActive(true);
      return;
    }

    if (event.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);

    void addFiles(event.dataTransfer.files);
  };

  const handleFileSelect = (event) => {
    void addFiles(event.target.files);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const removeFile = (indexToRemove) => {
    setFiles((current) => current.filter((_, index) => index !== indexToRemove));
  };

  const handleDownload = (file) => {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleReupload = (index) => {
    setReplaceIndex(index);
    fileInputRef.current?.click();
  };

  const handleSelectFiles = () => {
    setReplaceIndex(null);
    fileInputRef.current?.click();
  };

  // Sends the file's rows to the server (POST /admin/drivers/bulk-import) and keeps what it answered, row by row.
  const handleImport = async (index) => {
    const file = files[index];
    if (!file || importingIndex !== null) return;
    setImportingIndex(index);
    setError('');
    try {
      const parsed = await parseDriverImportFile(file);
      if (!parsed.valid) {
        setError(parsed.message);
        return;
      }
      const response = await adminService.bulkImportDrivers({ drivers: parsed.rows });
      const result = response?.data || {};
      setResults((current) => ({
        ...current,
        [fileKey(file)]: {
          created: result.created_count || 0,
          skipped: result.skipped_count || 0,
          failed: result.error_count || 0,
          errors: Array.isArray(result.errors) ? result.errors : [],
        },
      }));
      if ((result.created_count || 0) > 0) toast.success(`Imported ${result.created_count} drivers`);
      else toast.error('No drivers were imported. See the result under the file.');
    } catch (importError) {
      setError(importError?.message || importError?.response?.data?.message || 'Failed to import drivers.');
    } finally {
      setImportingIndex(null);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6 lg:p-8">
      <div className="mb-6">
        <div className="flex items-center gap-1.5 text-xs text-gray-400 mb-2">
          <span>Drivers</span>
          <ChevronRight size={12} />
          <span className="text-gray-700">Bulk Upload</span>
        </div>

        <div className="flex items-center justify-between gap-4">
          <h1 className="text-xl font-semibold text-gray-900">Bulk Upload</h1>
          <button
            type="button"
            onClick={() => navigate('/taxi/admin/drivers')}
            className="flex items-center gap-2 px-4 py-2 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
          >
            <ArrowLeft size={16} /> Back
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex flex-col gap-4 mb-6 pb-4 border-b border-gray-100 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600">
              <UploadCloud size={18} />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-900">Upload Driver File</h3>
              <p className="text-xs text-gray-400">
                File columns: {DRIVER_IMPORT_COLUMNS.join(', ')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSelectFiles}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-700"
          >
            <UploadCloud size={16} /> Select Files
          </button>
        </div>

        <div
          onDragEnter={handleDrag}
          onDragLeave={handleDrag}
          onDragOver={handleDrag}
          onDrop={handleDrop}
          className={`rounded-lg border transition-colors ${
            dragActive ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200 bg-white'
          }`}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50">
                  <th className="px-4 py-3 text-xs font-semibold text-gray-900">File</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-900">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {files.length === 0 ? (
                  <tr>
                    <td colSpan="2" className="px-4 py-14 text-center text-sm font-medium text-gray-400">
                      No files selected. Use Select Files above, then Import.
                    </td>
                  </tr>
                ) : (
                  files.map((selectedFile, index) => (
                    <React.Fragment key={`${selectedFile.name}-${selectedFile.lastModified}-${index}`}>
                    <tr className="hover:bg-gray-50/60 transition-colors">
                      <td className="px-4 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                            <FileText size={18} />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-gray-900">{selectedFile.name}</p>
                            <p className="mt-0.5 text-xs text-gray-400">{formatFileSize(selectedFile.size)}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => handleImport(index)}
                            disabled={importingIndex !== null}
                            title="Import drivers from this file"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <UploadCloud size={14} /> {importingIndex === index ? 'Importing...' : 'Import'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownload(selectedFile)}
                            title="Download"
                            className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-indigo-50 hover:text-indigo-600"
                          >
                            <Download size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReupload(index)}
                            title="Re-upload"
                            className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-emerald-50 hover:text-emerald-600"
                          >
                            <RefreshCw size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeFile(index)}
                            title="Remove"
                            className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          >
                            <X size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {results[fileKey(selectedFile)] && (
                      <tr>
                        <td colSpan="2" className="bg-gray-50 px-4 py-3 text-xs text-gray-600">
                          <p className="font-medium text-gray-800">
                            Imported {results[fileKey(selectedFile)].created}, skipped {results[fileKey(selectedFile)].skipped} (already registered), errors {results[fileKey(selectedFile)].failed}.
                            Imported drivers are pending until you approve them with their documents.
                          </p>
                          {results[fileKey(selectedFile)].errors.slice(0, 8).map((rowError) => (
                            <p key={`${rowError.line}-${rowError.message}`} className="mt-1 text-rose-600">Line {rowError.line}: {rowError.message}</p>
                          ))}
                          {results[fileKey(selectedFile)].errors.length > 8 && (
                            <p className="mt-1 text-gray-400">and {results[fileKey(selectedFile)].errors.length - 8} more rows with errors.</p>
                          )}
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="border-t border-gray-100 bg-gray-50 px-4 py-3 text-sm text-gray-500">
            Drivers whose phone number is already registered are skipped. Every row is checked by the server; rows with errors are listed under the file.
          </div>

          {error && (
            <div className="border-t border-rose-100 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-600">
              {error}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept=".csv,.xlsx"
            multiple={replaceIndex === null}
            onChange={handleFileSelect}
          />
        </div>
      </div>
    </div>
  );
};

export default DriverBulkUpload;

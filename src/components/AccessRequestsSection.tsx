/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { AccessRequest, AccessRequestStatus } from '../types';
import { findRole, normalizeRoleKey } from '../utils/rbac';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';

const STATUS_BADGE: Record<AccessRequestStatus, { label: string; className: string }> = {
  pending: {
    label: 'En attente',
    className: 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]',
  },
  approved: {
    label: 'Confirmé',
    className: 'bg-[#DCFCE7] text-[#166534] border border-[#BBF7D0]',
  },
  rejected: {
    label: 'Refusé',
    className: 'bg-[#FEE2E2] text-[#991B1B] border border-[#FECACA]',
  },
};

export const AccessRequestsSection: React.FC = () => {
  const {
    currentUser,
    roles,
    employees,
    fetchAccessRequests,
    approveAccessRequest,
    rejectAccessRequest,
    updateAccessRequest,
    deleteAccessRequest,
    exportAccessRequestsCsv,
  } = useApp();
  const { tRole } = useI18n();

  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | AccessRequestStatus>('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [approveTarget, setApproveTarget] = useState<AccessRequest | null>(null);
  const [approveRole, setApproveRole] = useState<string>('employe');
  const [approveEmployeeId, setApproveEmployeeId] = useState<string>('');
  const [approveNotes, setApproveNotes] = useState<string>('');

  const [rejectTarget, setRejectTarget] = useState<AccessRequest | null>(null);
  const [rejectNotes, setRejectNotes] = useState<string>('');

  const [editTarget, setEditTarget] = useState<AccessRequest | null>(null);
  const [editForm, setEditForm] = useState<{
    name: string;
    notes: string;
    assigned_role: string;
    employee_id: string;
    status: AccessRequestStatus;
  }>({
    name: '',
    notes: '',
    assigned_role: '',
    employee_id: '',
    status: 'pending',
  });

  const [deleteTarget, setDeleteTarget] = useState<AccessRequest | null>(null);

  const callerIsSuperAdmin = useMemo(() => {
    const norm = normalizeRoleKey(currentUser.role);
    if (norm === 'super_admin') return true;
    const roleObj = findRole(currentUser.role_id || currentUser.role, roles);
    return roleObj ? normalizeRoleKey(roleObj.key) === 'super_admin' : false;
  }, [currentUser.role, currentUser.role_id, roles]);

  const assignableRoles = useMemo(
    () =>
      roles.filter((r) => {
        if (callerIsSuperAdmin) return true;
        return normalizeRoleKey(r.key) !== 'super_admin';
      }),
    [roles, callerIsSuperAdmin]
  );

  const showFeedback = (type: 'success' | 'error', message: string) => {
    setFeedback({ type, message });
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const loadRequests = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAccessRequests('all');
      if (res.success && res.data) {
        setRequests(res.data);
      } else {
        showFeedback('error', res.error || 'Impossible de charger la liste d’attente.');
      }
    } finally {
      setLoading(false);
    }
  }, [fetchAccessRequests]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const stats = useMemo(() => {
    const pending = requests.filter((r) => r.status === 'pending').length;
    const approved = requests.filter((r) => r.status === 'approved').length;
    const rejected = requests.filter((r) => r.status === 'rejected').length;
    return { total: requests.length, pending, approved, rejected };
  }, [requests]);

  const filteredRequests = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!term) return true;
      return (
        r.email.toLowerCase().includes(term) ||
        r.name.toLowerCase().includes(term) ||
        r.id.toLowerCase().includes(term) ||
        (r.notes || '').toLowerCase().includes(term) ||
        (r.assigned_role || '').toLowerCase().includes(term)
      );
    });
  }, [requests, searchTerm, statusFilter]);

  const openApproveModal = (req: AccessRequest) => {
    const preferred =
      req.assigned_role && assignableRoles.some((r) => r.key === req.assigned_role)
        ? req.assigned_role
        : assignableRoles.find((r) => normalizeRoleKey(r.key) === 'employe')?.key ||
          assignableRoles[0]?.key ||
          'employe';
    setApproveTarget(req);
    setApproveRole(preferred);
    setApproveEmployeeId(req.employee_id || '');
    setApproveNotes(req.notes || '');
  };

  const openRejectModal = (req: AccessRequest) => {
    setRejectTarget(req);
    setRejectNotes(req.notes || '');
  };

  const openEditModal = (req: AccessRequest) => {
    setEditTarget(req);
    setEditForm({
      name: req.name || '',
      notes: req.notes || '',
      assigned_role: req.assigned_role || '',
      employee_id: req.employee_id || '',
      status: req.status,
    });
  };

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget) return;
    setSubmitting(true);
    try {
      const res = await approveAccessRequest(approveTarget.id, {
        role: approveRole,
        employee_id: approveEmployeeId,
        notes: approveNotes,
      });
      if (!res.success || !res.data) {
        showFeedback('error', res.error || 'Échec de la validation.');
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === approveTarget.id ? res.data! : r)));
      showFeedback('success', `Accès confirmé pour ${approveTarget.email} (${approveRole}).`);
      setApproveTarget(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setSubmitting(true);
    try {
      const res = await rejectAccessRequest(rejectTarget.id, rejectNotes);
      if (!res.success || !res.data) {
        showFeedback('error', res.error || 'Échec du refus.');
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === rejectTarget.id ? res.data! : r)));
      showFeedback('success', `Demande refusée pour ${rejectTarget.email}.`);
      setRejectTarget(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSubmitting(true);
    try {
      const res = await updateAccessRequest(editTarget.id, editForm);
      if (!res.success || !res.data) {
        showFeedback('error', res.error || 'Échec de la mise à jour de l’enregistrement.');
        return;
      }
      setRequests((prev) => prev.map((r) => (r.id === editTarget.id ? res.data! : r)));
      showFeedback('success', 'Enregistrement de la liste d’attente mis à jour.');
      setEditTarget(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      const res = await deleteAccessRequest(deleteTarget.id);
      if (!res.success) {
        showFeedback('error', res.error || 'Échec de la suppression.');
        return;
      }
      setRequests((prev) => prev.filter((r) => r.id !== deleteTarget.id));
      showFeedback('success', 'Enregistrement supprimé de la liste d’attente (les comptes utilisateurs actifs restent inchangés).');
      setDeleteTarget(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const res = await exportAccessRequestsCsv(statusFilter);
      if (!res.success || res.csv === undefined) {
        showFeedback('error', res.error || 'Échec de l’export CSV.');
        return;
      }
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `waitlist_google_${statusFilter}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showFeedback('success', 'Export CSV généré et journalisé.');
    } finally {
      setExporting(false);
    }
  };

  const renderRoleLabel = (roleKey?: string) => {
    if (!roleKey) return '—';
    const found = findRole(roleKey, roles);
    return found ? tRole(found.key, found.name) : roleKey;
  };

  return (
    <div className="space-y-5">
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center gap-2.5 ${
            feedback.type === 'success'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#FDF2F4] border-[#F2C6D0] text-[#9F1239]'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="ios-card p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#546A8E]">Total</div>
          <div className="text-2xl font-bold text-[#0D1B38] mt-1 tabular-nums">{stats.total}</div>
        </div>
        <div className="ios-card p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#92400E]">En attente</div>
          <div className="text-2xl font-bold text-[#B45309] mt-1 tabular-nums">{stats.pending}</div>
        </div>
        <div className="ios-card p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#166534]">Confirmés</div>
          <div className="text-2xl font-bold text-[#15803D] mt-1 tabular-nums">{stats.approved}</div>
        </div>
        <div className="ios-card p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#991B1B]">Refusés</div>
          <div className="text-2xl font-bold text-[#B91C1C] mt-1 tabular-nums">{stats.rejected}</div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="ios-card p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-[#647B9E] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Rechercher email, nom, ID..."
              className="w-full h-10 ps-9 pe-3 rounded-xl bg-[#F5F8FC] border border-[#CFDDED] text-xs text-[#0D1B38] placeholder:text-[#7E92B0] focus:outline-none focus:border-[#0284C7]"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | AccessRequestStatus)}
            aria-label="Filtrer par statut"
            className="h-10 px-3 rounded-xl bg-[#F5F8FC] border border-[#CFDDED] text-xs font-medium text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
          >
            <option value="all">Tous les statuts</option>
            <option value="pending">En attente</option>
            <option value="approved">Confirmés</option>
            <option value="rejected">Refusés</option>
          </select>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadRequests()}
            disabled={loading}
            className="h-10 px-3.5 rounded-xl bg-white hover:bg-[#EFF4FB] border border-[#CFDDED] text-xs font-semibold text-[#0D1B38] flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#546A8E] ${loading ? 'animate-spin' : ''}`} />
            <span>Actualiser</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            disabled={exporting}
            className="h-10 px-3.5 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
          >
            {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>Exporter CSV</span>
          </button>
        </div>
      </div>

      {/* Info Banner */}
      <div className="p-3.5 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-[#1E3A8A] text-xs flex items-start gap-2.5">
        <Clock className="w-4 h-4 text-[#0284C7] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Tout compte Google non ajouté préalablement est automatiquement bloqué en <strong>liste d’attente</strong> jusqu’à confirmation par un <strong>Admin</strong> ou <strong>Super Admin</strong>. Modifier ou supprimer un enregistrement ici affecte uniquement l’historique de la liste d’attente (jamais un compte utilisateur actif).
        </p>
      </div>

      {/* Table / Empty / Loading */}
      <div className="ios-card overflow-hidden">
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-xs text-[#546A8E]">
            <Loader2 className="w-4 h-4 animate-spin text-[#0284C7]" />
            <span>Chargement de la liste d’attente…</span>
          </div>
        ) : filteredRequests.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <div className="text-sm font-semibold text-[#0D1B38]">Aucune demande trouvée</div>
            <div className="text-xs text-[#546A8E]">
              Les nouvelles connexions Google non autorisées apparaîtront automatiquement ici.
            </div>
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-start border-collapse">
                <thead>
                  <tr className="bg-[#F5F8FC] border-b border-[#CFDDED] text-[11px] font-semibold uppercase tracking-wide text-[#546A8E]">
                    <th className="py-3 px-4 text-start">Demandeur</th>
                    <th className="py-3 px-4 text-start">Statut</th>
                    <th className="py-3 px-4 text-start">Rôle assigné</th>
                    <th className="py-3 px-4 text-start">Tentatives</th>
                    <th className="py-3 px-4 text-start">Dernière tentative</th>
                    <th className="py-3 px-4 text-start">Notes</th>
                    <th className="py-3 px-4 text-end">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4ECF6] text-xs">
                  {filteredRequests.map((req) => {
                    const badge = STATUS_BADGE[req.status];
                    return (
                      <tr key={req.id} className="hover:bg-[#F8FBFF] transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-[#0D1B38]">{req.name}</div>
                          <div className="text-[#546A8E] font-mono text-[11px]">{req.email}</div>
                          <div className="text-[10px] text-[#7E92B0] mt-0.5">{req.id}</div>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${badge.className}`}>
                            {badge.label}
                          </span>
                          {req.reviewed_by && (
                            <div className="text-[10px] text-[#647B9E] mt-1">Par {req.reviewed_by}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-[#0D1B38] font-medium whitespace-nowrap">
                          {renderRoleLabel(req.assigned_role)}
                        </td>
                        <td className="py-3.5 px-4 text-[#0D1B38] tabular-nums">{req.attempt_count}</td>
                        <td className="py-3.5 px-4 text-[#546A8E] whitespace-nowrap font-mono text-[11px]">
                          {req.last_attempt_at || req.requested_at}
                        </td>
                        <td className="py-3.5 px-4 text-[#546A8E] max-w-[180px] truncate" title={req.notes || ''}>
                          {req.notes || '—'}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap text-end">
                          <div className="inline-flex items-center gap-1.5">
                            {req.status !== 'approved' && (
                              <button
                                type="button"
                                onClick={() => openApproveModal(req)}
                                title="Confirmer et créer l'accès"
                                className="p-2 rounded-lg bg-[#DCFCE7] hover:bg-[#BBF7D0] text-[#166534] transition-colors cursor-pointer"
                              >
                                <UserCheck className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {req.status !== 'rejected' && (
                              <button
                                type="button"
                                onClick={() => openRejectModal(req)}
                                title="Refuser la demande"
                                className="p-2 rounded-lg bg-[#FEF3C7] hover:bg-[#FDE68A] text-[#92400E] transition-colors cursor-pointer"
                              >
                                <UserX className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditModal(req)}
                              title="Modifier l'enregistrement"
                              className="p-2 rounded-lg bg-[#EFF4FB] hover:bg-[#DAE5F2] text-[#0D1B38] transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(req)}
                              title="Supprimer l'enregistrement"
                              className="p-2 rounded-lg bg-[#FEE2E2] hover:bg-[#FECACA] text-[#991B1B] transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <div className="lg:hidden divide-y divide-[#E4ECF6]">
              {filteredRequests.map((req) => {
                const badge = STATUS_BADGE[req.status];
                return (
                  <div key={req.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#0D1B38] truncate">{req.name}</div>
                        <div className="text-xs font-mono text-[#546A8E] truncate">{req.email}</div>
                      </div>
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${badge.className}`}>
                        {badge.label}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px] text-[#546A8E]">
                      <div>Rôle: <span className="text-[#0D1B38] font-medium">{renderRoleLabel(req.assigned_role)}</span></div>
                      <div>Tentatives: <span className="text-[#0D1B38] font-medium tabular-nums">{req.attempt_count}</span></div>
                      <div className="col-span-2 font-mono">{req.last_attempt_at || req.requested_at}</div>
                      {req.notes && <div className="col-span-2 text-[#0D1B38]">{req.notes}</div>}
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      {req.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => openApproveModal(req)}
                          className="flex-1 h-9 rounded-lg bg-[#DCFCE7] text-[#166534] text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>Confirmer</span>
                        </button>
                      )}
                      {req.status !== 'rejected' && (
                        <button
                          type="button"
                          onClick={() => openRejectModal(req)}
                          className="flex-1 h-9 rounded-lg bg-[#FEF3C7] text-[#92400E] text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          <span>Refuser</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditModal(req)}
                        aria-label="Modifier"
                        className="h-9 w-9 rounded-lg bg-[#EFF4FB] text-[#0D1B38] flex items-center justify-center cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(req)}
                        aria-label="Supprimer"
                        className="h-9 w-9 rounded-lg bg-[#FEE2E2] text-[#991B1B] flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Approve Modal */}
      {approveTarget && (
        <div className="fixed inset-0 z-50 bg-[#0B1733]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleApproveSubmit} className="w-full max-w-md bg-white rounded-2xl border border-[#CFDDED] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E4ECF6] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0D1B38]">Confirmer l’accès Google</h3>
              <button type="button" onClick={() => setApproveTarget(null)} className="p-1 text-[#546A8E] hover:text-[#0D1B38] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <div className="p-3 rounded-xl bg-[#F5F8FC] border border-[#CFDDED]">
                <div className="font-semibold text-[#0D1B38]">{approveTarget.name}</div>
                <div className="font-mono text-[#546A8E] mt-0.5">{approveTarget.email}</div>
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1.5">Rôle à attribuer</label>
                <select
                  required
                  value={approveRole}
                  onChange={(e) => setApproveRole(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                >
                  {assignableRoles.map((r) => (
                    <option key={r.id} value={r.key}>
                      {tRole(r.key, r.name)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1.5">Fiche employé liée (optionnel)</label>
                <select
                  value={approveEmployeeId}
                  onChange={(e) => setApproveEmployeeId(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                >
                  <option value="">Aucune</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {`${emp.prenom} ${emp.nom}`.trim()} ({emp.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1.5">Notes</label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={approveNotes}
                  onChange={(e) => setApproveNotes(e.target.value)}
                  placeholder="Motif ou note de validation…"
                  className="w-full p-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-[#F5F8FC] border-t border-[#E4ECF6] flex justify-end gap-2">
              <button type="button" onClick={() => setApproveTarget(null)} className="h-9 px-4 rounded-xl bg-white border border-[#CFDDED] text-xs font-semibold text-[#0D1B38] cursor-pointer">
                Annuler
              </button>
              <button type="submit" disabled={submitting} className="h-9 px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 cursor-pointer">
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirmer l’accès</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reject Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-[#0B1733]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleRejectSubmit} className="w-full max-w-md bg-white rounded-2xl border border-[#CFDDED] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E4ECF6] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0D1B38]">Refuser la demande</h3>
              <button type="button" onClick={() => setRejectTarget(null)} className="p-1 text-[#546A8E] hover:text-[#0D1B38] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <p className="text-[#546A8E]">
                Le compte <strong className="text-[#0D1B38]">{rejectTarget.email}</strong> restera bloqué et ne pourra pas accéder à l’application.
              </p>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1.5">Motif du refus (optionnel)</label>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={rejectNotes}
                  onChange={(e) => setRejectNotes(e.target.value)}
                  placeholder="Expliquer la raison du refus…"
                  className="w-full p-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-[#F5F8FC] border-t border-[#E4ECF6] flex justify-end gap-2">
              <button type="button" onClick={() => setRejectTarget(null)} className="h-9 px-4 rounded-xl bg-white border border-[#CFDDED] text-xs font-semibold text-[#0D1B38] cursor-pointer">
                Annuler
              </button>
              <button type="submit" disabled={submitting} className="h-9 px-4 rounded-xl bg-[#B45309] hover:bg-[#92400E] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 cursor-pointer">
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Refuser</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Record Modal (record metadata only) */}
      {editTarget && (
        <div className="fixed inset-0 z-50 bg-[#0B1733]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleEditSubmit} className="w-full max-w-md bg-white rounded-2xl border border-[#CFDDED] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E4ECF6] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0D1B38]">Modifier l’enregistrement</h3>
              <button type="button" onClick={() => setEditTarget(null)} className="p-1 text-[#546A8E] hover:text-[#0D1B38] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 text-xs">
              <div className="p-2.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E]">
                Enregistrement uniquement : cette modification ne change aucun compte utilisateur actif.
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1">Nom</label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={editForm.name}
                  onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1">Statut de l’enregistrement</label>
                <select
                  value={editForm.status}
                  onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value as AccessRequestStatus }))}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                >
                  <option value="pending">En attente</option>
                  <option value="approved">Confirmé</option>
                  <option value="rejected">Refusé</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1">Rôle assigné (note)</label>
                <select
                  value={editForm.assigned_role}
                  onChange={(e) => setEditForm((f) => ({ ...f, assigned_role: e.target.value }))}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                >
                  <option value="">Aucun</option>
                  {assignableRoles.map((r) => (
                    <option key={r.id} value={r.key}>
                      {tRole(r.key, r.name)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1">Employee ID (note)</label>
                <select
                  value={editForm.employee_id}
                  onChange={(e) => setEditForm((f) => ({ ...f, employee_id: e.target.value }))}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                >
                  <option value="">Aucun</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {`${emp.prenom} ${emp.nom}`.trim()} ({emp.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B38] mb-1">Notes</label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={editForm.notes}
                  onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full p-3 rounded-xl bg-white border border-[#C9D8EB] text-xs text-[#0D1B38] focus:outline-none focus:border-[#0284C7]"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-[#F5F8FC] border-t border-[#E4ECF6] flex justify-end gap-2">
              <button type="button" onClick={() => setEditTarget(null)} className="h-9 px-4 rounded-xl bg-white border border-[#CFDDED] text-xs font-semibold text-[#0D1B38] cursor-pointer">
                Annuler
              </button>
              <button type="submit" disabled={submitting} className="h-9 px-4 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 cursor-pointer">
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Enregistrer</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Record Confirm Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-[#0B1733]/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#CFDDED] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E4ECF6] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0D1B38]">Supprimer l’enregistrement</h3>
              <button type="button" onClick={() => setDeleteTarget(null)} className="p-1 text-[#546A8E] hover:text-[#0D1B38] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-[#546A8E]">
              <p>
                Voulez-vous supprimer l’enregistrement <strong className="text-[#0D1B38]">{deleteTarget.id}</strong> ({deleteTarget.email}) de la liste d’attente ?
              </p>
              <div className="p-2.5 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] text-[#1E3A8A]">
                Enregistrement uniquement : cette suppression ne supprime aucun compte utilisateur déjà approuvé.
              </div>
            </div>
            <div className="px-5 py-3.5 bg-[#F5F8FC] border-t border-[#E4ECF6] flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="h-9 px-4 rounded-xl bg-white border border-[#CFDDED] text-xs font-semibold text-[#0D1B38] cursor-pointer">
                Annuler
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDeleteConfirm()}
                className="h-9 px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Supprimer l’enregistrement</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

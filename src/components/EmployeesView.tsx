/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useI18n } from '../context/I18nContext';
import { Employee, ContractType, EmployeeStatus } from '../types';
import { formatDH, sanitizeForSheet } from '../utils/calculations';
import {
  UserPlus,
  Search,
  AlertCircle,
  CheckCircle2,
  History,
  Phone,
  Mail,
  MapPin,
  X,
  Edit2,
  UserX,
  UserCheck,
  Trash2,
  Download,
  RefreshCw,
  Loader2,
} from 'lucide-react';

const createEmptyEmployeeForm = () => ({
  matricule: '',
  nom: '',
  prenom: '',
  cin: '',
  date_naissance: '1995-01-01',
  telephone: '+212 6',
  email: '',
  adresse: 'Casablanca',
  poste: 'Développeur Full-Stack',
  departement: 'Technique',
  type_contrat: 'CDI' as ContractType,
  date_embauche: new Date().toISOString().split('T')[0],
  date_fin_contrat: '',
  salaire_brut_base: 12000,
  salaire_net_base: 9800,
  numero_cnss: '',
  mode_paiement: 'virement' as Employee['mode_paiement'],
  rib: '',
  statut: 'actif' as EmployeeStatus,
  hourly_cost: 150,
});

export const EmployeesView: React.FC = () => {
  const {
    employees,
    employeeHistory,
    addEmployee,
    updateEmployee,
    deactivateEmployee,
    reactivateEmployee,
    deleteEmployee,
    refreshAuthData,
    queryList,
    isRefreshing,
  } = useApp();
  const { t } = useI18n();

  const detailCardRef = useRef<HTMLDivElement | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterDepartement, setFilterDepartement] = useState('all');
  const [filterStatut, setFilterStatut] = useState('all');
  const [serverFilteredEmployees, setServerFilteredEmployees] = useState<Employee[] | null>(null);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [confirmDeleteEmp, setConfirmDeleteEmp] = useState<Employee | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [formData, setFormData] = useState(createEmptyEmployeeForm);
  const [editData, setEditData] = useState<Partial<Employee>>({});
  const [editMotif, setEditMotif] = useState('');

  const departments = [
    'Technique',
    'Finance',
    'Commercial',
    'Ressources Humaines',
    'Direction',
    'Support & Déploiement',
  ];

  // Always derive selectedEmployee from live employees list so edits/status/refresh are never stale
  const selectedEmployee = useMemo(() => {
    if (selectedEmployeeId) {
      const found = employees.find((e) => e.id === selectedEmployeeId);
      if (found) return found;
    }
    return employees[0] || null;
  }, [employees, selectedEmployeeId]);

  const showFeedback = (type: 'success' | 'error', message: string) => {
    setFeedback({ type, message });
    window.setTimeout(() => setFeedback(null), 5000);
  };

  const translateEmployeeStatus = (status: EmployeeStatus) => {
    if (status === 'actif') return t('emp.status.actif');
    if (status === 'suspendu') return t('emp.status.suspendu');
    return t('emp.status.sorti');
  };

  const isExpiringSoon = (emp: Employee) => {
    if (!emp.date_fin_contrat) return false;
    const diff = new Date(emp.date_fin_contrat).getTime() - new Date().getTime();
    const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
    return days >= 0 && days <= 30;
  };

  useEffect(() => {
    const trimmed = searchTerm.trim();
    if (!trimmed && filterDepartement === 'all' && filterStatut === 'all') {
      setServerFilteredEmployees(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const res = await queryList<Employee>('/api/employees', {
          search: trimmed,
          departement: filterDepartement,
          statut: filterStatut,
        });
        if (cancelled) return;
        if (res.ok) {
          setServerFilteredEmployees(res.data);
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchTerm, filterDepartement, filterStatut, employees]);

  const filteredEmployees = serverFilteredEmployees ?? employees;

  const handleSelectEmployee = (emp: Employee) => {
    setSelectedEmployeeId(emp.id);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      window.requestAnimationFrame(() => {
        detailCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  const handleOpenNew = () => {
    setFormData(createEmptyEmployeeForm());
    setIsNewModalOpen(true);
  };

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.nom.trim() || !formData.prenom.trim() || !formData.email.trim()) return;
    setSubmitting(true);
    try {
      const res = await addEmployee({
        ...formData,
        matricule: formData.matricule.trim(),
        nom: formData.nom.trim(),
        prenom: formData.prenom.trim(),
        email: formData.email.trim().toLowerCase(),
        telephone: formData.telephone.trim(),
        salaire_brut_base: Number(formData.salaire_brut_base) || 0,
        salaire_net_base: Number(formData.salaire_net_base) || 0,
        hourly_cost: Number(formData.hourly_cost) || 0,
      });
      if (!res.success || !res.employee) {
        showFeedback('error', res.error || 'Échec de la création de l’employé.');
        return;
      }
      setIsNewModalOpen(false);
      setSelectedEmployeeId(res.employee.id);
      setFormData(createEmptyEmployeeForm());
      showFeedback('success', `Employé ${res.employee.prenom} ${res.employee.nom} ajouté (${res.employee.matricule}).`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEdit = (emp: Employee) => {
    setEditData({
      prenom: emp.prenom,
      nom: emp.nom,
      poste: emp.poste,
      departement: emp.departement,
      type_contrat: emp.type_contrat,
      statut: emp.statut,
      salaire_brut_base: emp.salaire_brut_base,
      salaire_net_base: emp.salaire_net_base,
      telephone: emp.telephone,
      email: emp.email,
      adresse: emp.adresse,
      cin: emp.cin,
      numero_cnss: emp.numero_cnss,
      rib: emp.rib,
      hourly_cost: emp.hourly_cost,
      date_fin_contrat: emp.date_fin_contrat || '',
    });
    setEditMotif('');
    setIsEditModalOpen(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmployee) return;
    setSubmitting(true);
    try {
      const res = await updateEmployee(
        selectedEmployee.id,
        {
          ...editData,
          salaire_brut_base: Number(editData.salaire_brut_base) || 0,
          salaire_net_base: Number(editData.salaire_net_base) || 0,
          hourly_cost: Number(editData.hourly_cost) || 0,
        },
        editMotif
      );
      if (!res.success) {
        showFeedback('error', res.error || 'Échec de la modification de l’employé.');
        return;
      }
      setIsEditModalOpen(false);
      showFeedback('success', `Fiche de ${res.employee?.prenom || selectedEmployee.prenom} mise à jour.`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (emp: Employee) => {
    setSubmitting(true);
    try {
      const res = emp.statut === 'actif' ? await deactivateEmployee(emp.id) : await reactivateEmployee(emp.id);
      if (!res.success) {
        showFeedback('error', res.error || 'Impossible de modifier le statut.');
        return;
      }
      showFeedback(
        'success',
        emp.statut === 'actif'
          ? `${emp.prenom} ${emp.nom} est maintenant suspendu.`
          : `${emp.prenom} ${emp.nom} est réactivé.`
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteEmp) return;
    setSubmitting(true);
    try {
      const res = await deleteEmployee(confirmDeleteEmp.id);
      if (!res.success) {
        showFeedback('error', res.error || 'Impossible de supprimer cet employé.');
        setConfirmDeleteEmp(null);
        return;
      }
      if (selectedEmployeeId === confirmDeleteEmp.id) {
        setSelectedEmployeeId(null);
      }
      showFeedback('success', `Employé ${confirmDeleteEmp.prenom} ${confirmDeleteEmp.nom} supprimé.`);
      setConfirmDeleteEmp(null);
    } finally {
      setSubmitting(false);
    }
  };

  const exportEmployeesCSV = () => {
    const csvCell = (val: unknown) => `"${sanitizeForSheet(val === undefined || val === null ? '' : String(val)).replace(/"/g, '""')}"`;
    const headers = ['Matricule', 'Nom', 'Prénom', 'Poste', 'Département', 'Contrat', 'Salaire Brut', 'Statut', 'Email'];
    const rows = employees.map((e) => [
      e.matricule,
      e.nom,
      e.prenom,
      e.poste,
      e.departement,
      e.type_contrat,
      e.salaire_brut_base,
      e.statut,
      e.email,
    ]);
    const csvText = '\uFEFF' + [headers.map(csvCell).join(';'), ...rows.map((r) => r.map(csvCell).join(';'))].join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `employes_devnapp_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-[18px] border text-xs font-medium flex items-center gap-2.5 ${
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

      {/* Top action bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl sm:text-[22px] font-bold text-[#0D1B38] tracking-[-0.02em]">{t('emp.title')}</h2>
          <div className="text-xs text-[#546A8E] mt-0.5">
            {t('emp.subtitle', { count: employees.length })}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void refreshAuthData()}
            disabled={isRefreshing}
            title="Actualiser"
            className="flex items-center justify-center w-9 h-9 min-h-[38px] ios-btn-secondary shrink-0 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#0284C7] ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={exportEmployeesCSV}
            className="flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs ios-btn-secondary whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#0284C7]" />
            <span>{t('common.exportCsv')}</span>
          </button>
          <button
            type="button"
            onClick={handleOpenNew}
            className="flex items-center gap-1.5 px-4 py-2 min-h-[38px] text-xs ios-btn-primary whitespace-nowrap shrink-0 cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>{t('emp.addBtn')}</span>
          </button>
        </div>
      </div>

      {/* Expiration alert box (RH-9) */}
      {employees.some(isExpiringSoon) && (
        <div className="bg-[#FEF3D6]/90 backdrop-blur-xl border border-[#F2D388] rounded-[20px] p-3.5 flex items-start gap-3 shadow-[inset_0_1px_0_rgba(254,249,231,0.85)]">
          <AlertCircle className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
          <div className="text-xs text-[#8F5600]">
            <span className="font-semibold">{t('emp.expiringAlert')} </span>
            {employees
              .filter(isExpiringSoon)
              .map((e) => `${e.prenom} ${e.nom} (${e.type_contrat} - ${e.date_fin_contrat})`)
              .join(', ')}
            . {t('emp.expiringSuffix')}
          </div>
        </div>
      )}

      {/* Main split: Table on Left / Employee 360° Card on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left List: 7 cols */}
        <div className="lg:col-span-7 ios-card flex flex-col overflow-hidden">
          {/* Filters bar */}
          <div className="p-3.5 border-b border-[#DAE5F2] flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-[#627799] absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder={t('emp.searchPlaceholder')}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full ps-9 pe-3 py-2 text-xs ios-input placeholder:text-[#6B80A3]"
              />
            </div>

            <select
              value={filterDepartement}
              onChange={(e) => setFilterDepartement(e.target.value)}
              className="text-xs ios-input py-2 px-3 text-[#273B63] flex-1 sm:flex-none"
            >
              <option value="all">{t('emp.allDepts')}</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <select
              value={filterStatut}
              onChange={(e) => setFilterStatut(e.target.value)}
              className="text-xs ios-input py-2 px-3 text-[#273B63] flex-1 sm:flex-none"
            >
              <option value="all">{t('emp.allStatuses')}</option>
              <option value="actif">{t('emp.status.actif')}</option>
              <option value="suspendu">{t('emp.status.suspendu')}</option>
              <option value="sorti">{t('emp.status.sorti')}</option>
            </select>
          </div>

          {/* Mobile Card List (< md) */}
          <div className="md:hidden divide-y divide-[#DCE6F3] max-h-[380px] overflow-y-auto">
            {filteredEmployees.map((emp) => {
              const isSelected = selectedEmployee?.id === emp.id;
              const expiring = isExpiringSoon(emp);
              return (
                <div
                  key={emp.id}
                  onClick={() => handleSelectEmployee(emp)}
                  className={`p-3.5 cursor-pointer transition-colors space-y-2 ${
                    isSelected ? 'bg-[#DCE9F9]' : 'hover:bg-[#E7EFFA]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-[#DCE6F4] text-[#0D1B38] border border-[#C5D6EC] flex items-center justify-center font-bold text-xs shrink-0">
                        {emp.prenom.charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-xs text-[#0D1B38] truncate">
                          {emp.prenom} {emp.nom}
                        </div>
                        <div className="text-[11px] text-[#546A8E] truncate">
                          {emp.poste} · {emp.departement}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-medium shrink-0 ${
                        emp.statut === 'actif'
                          ? 'text-emerald-700'
                          : emp.statut === 'suspendu'
                          ? 'text-amber-700'
                          : 'text-[#627799]'
                      }`}
                    >
                      {translateEmployeeStatus(emp.statut)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-[#546A8E] pt-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono">{emp.matricule}</span>
                      <span>·</span>
                      <span className="font-medium text-[#273B63]">{emp.type_contrat}</span>
                      {expiring && (
                        <span className="text-[10px] text-amber-700 font-semibold">{t('emp.endingSoon')}</span>
                      )}
                    </div>
                    <span className="font-mono font-bold text-[#0D1B38]">{formatDH(emp.salaire_brut_base)}</span>
                  </div>
                </div>
              );
            })}
            {filteredEmployees.length === 0 && (
              <div className="py-8 text-center text-[#627799] text-xs">{t('emp.noMatch')}</div>
            )}
          </div>

          {/* Desktop Table (>= md) */}
          <div className="hidden md:block overflow-x-auto flex-1">
            <table className="w-full text-start text-xs">
              <thead className="bg-[#E6EEF8] text-[#475E82] font-semibold border-b border-[#D1DFEE]">
                <tr>
                  <th className="py-2.5 px-4 text-start">{t('emp.col.employee')}</th>
                  <th className="py-2.5 px-3 text-start">{t('emp.col.roleDept')}</th>
                  <th className="py-2.5 px-3 text-start">{t('emp.col.contract')}</th>
                  <th className="py-2.5 px-3 text-end">{t('emp.col.grossSalary')}</th>
                  <th className="py-2.5 px-3 text-center">{t('emp.col.status')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCE6F3]">
                {filteredEmployees.map((emp) => {
                  const isSelected = selectedEmployee?.id === emp.id;
                  const expiring = isExpiringSoon(emp);

                  return (
                    <tr
                      key={emp.id}
                      onClick={() => handleSelectEmployee(emp)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-[#DCE9F9] font-medium' : 'hover:bg-[#E7EFFA]'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-full bg-[#DCE6F4] text-[#0D1B38] border border-[#C5D6EC] flex items-center justify-center font-bold text-xs shrink-0">
                            {emp.prenom.charAt(0)}
                          </div>
                          <div>
                            <div className="font-semibold text-[#0D1B38]">
                              {emp.prenom} {emp.nom}
                            </div>
                            <div className="text-[11px] text-[#627799] font-mono">{emp.matricule}</div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <div className="text-[#1C2E4F]">{emp.poste}</div>
                        <div className="text-[11px] text-[#546A8E]">{emp.departement}</div>
                      </td>

                      <td className="py-3 px-3">
                        <span className="font-medium text-[#273B63]">{emp.type_contrat}</span>
                        {expiring && (
                          <div className="text-[10px] text-amber-700 font-semibold">{t('emp.endingSoon')}</div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-end font-mono font-medium text-[#0D1B38]">
                        {formatDH(emp.salaire_brut_base)}
                      </td>

                      <td className="py-3 px-3 text-center">
                        <span
                          className={`text-[11px] font-medium ${
                            emp.statut === 'actif'
                              ? 'text-emerald-700'
                              : emp.statut === 'suspendu'
                              ? 'text-amber-700'
                              : 'text-[#627799]'
                          }`}
                        >
                          {translateEmployeeStatus(emp.statut)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {filteredEmployees.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[#627799] text-xs">
                      {t('emp.noMatch')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Detail: Employee 360° Card */}
        <div ref={detailCardRef} className="lg:col-span-5 ios-card p-4 sm:p-5 space-y-5 scroll-mt-20">
          {selectedEmployee ? (
            <>
              {/* Header card */}
              <div className="flex items-start justify-between gap-2 pb-4 border-b border-[#DAE5F2]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-[16px] bg-[#DFF0FC] border border-[#A5D3F3] text-[#0369A1] flex items-center justify-center font-bold text-lg shadow-2xs shrink-0">
                    {selectedEmployee.prenom.charAt(0)}
                    {selectedEmployee.nom.charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-[#0D1B38] tracking-tight truncate">
                      {selectedEmployee.prenom} {selectedEmployee.nom}
                    </h3>
                    <div className="text-xs text-[#546A8E] truncate">{selectedEmployee.poste}</div>
                    <div className="text-[11px] text-[#627799] font-mono mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span>{selectedEmployee.matricule}</span>
                      {selectedEmployee.cin && <span>· CIN: {selectedEmployee.cin}</span>}
                      <span
                        className={`font-sans font-semibold ${
                          selectedEmployee.statut === 'actif'
                            ? 'text-emerald-700'
                            : selectedEmployee.statut === 'suspendu'
                            ? 'text-amber-700'
                            : 'text-[#627799]'
                        }`}
                      >
                        · {translateEmployeeStatus(selectedEmployee.statut)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleOpenEdit(selectedEmployee)}
                    className="w-9 h-9 ios-btn-secondary flex items-center justify-center disabled:opacity-60 cursor-pointer"
                    title={t('emp.editTooltip')}
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleToggleStatus(selectedEmployee)}
                    className={`w-9 h-9 rounded-[12px] active:scale-[0.94] flex items-center justify-center transition-all disabled:opacity-60 cursor-pointer ${
                      selectedEmployee.statut === 'actif'
                        ? 'bg-[#FEF3C7] border border-[#FDE68A] text-[#92400E] hover:bg-[#FDE68A]'
                        : 'bg-[#DCFCE7] border border-[#BBF7D0] text-[#166534] hover:bg-[#BBF7D0]'
                    }`}
                    title={selectedEmployee.statut === 'actif' ? t('emp.deactivateTooltip') : 'Réactiver'}
                  >
                    {selectedEmployee.statut === 'actif' ? (
                      <UserX className="w-4 h-4" />
                    ) : (
                      <UserCheck className="w-4 h-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setConfirmDeleteEmp(selectedEmployee)}
                    className="w-9 h-9 rounded-[12px] bg-[#FCE8EC] border border-[#F3BCC8] text-[#9F1239] hover:bg-[#F9D8DF] active:scale-[0.94] flex items-center justify-center transition-all disabled:opacity-60 cursor-pointer"
                    title="Supprimer l'employé"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Contact info */}
              <div className="space-y-2 text-xs">
                <div className="flex items-center gap-2 text-[#3B4F73]">
                  <Mail className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
                  <span className="truncate">{selectedEmployee.email || '—'}</span>
                </div>
                <div className="flex items-center gap-2 text-[#3B4F73]">
                  <Phone className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
                  <span dir="ltr">{selectedEmployee.telephone || '—'}</span>
                </div>
                <div className="flex items-center gap-2 text-[#3B4F73]">
                  <MapPin className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
                  <span>{selectedEmployee.adresse || '—'}</span>
                </div>
              </div>

              {/* Contract & Compensation */}
              <div className="ios-well p-3.5 space-y-2.5 text-xs">
                <div className="font-semibold text-[#0D1B38] flex items-center justify-between">
                  <span>{t('emp.contractSection')}</span>
                  <span className="font-mono text-emerald-700">{selectedEmployee.type_contrat}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                  <div>
                    <span className="text-[#546A8E]">{t('emp.hireDate')}</span>
                    <div className="font-medium text-[#1C2E4F]">{selectedEmployee.date_embauche}</div>
                  </div>
                  <div>
                    <span className="text-[#546A8E]">{t('emp.endDate')}</span>
                    <div className="font-medium text-[#1C2E4F]">
                      {selectedEmployee.date_fin_contrat || t('emp.indefinite')}
                    </div>
                  </div>
                  <div>
                    <span className="text-[#546A8E]">{t('emp.grossBase')}</span>
                    <div className="font-mono font-bold text-[#0D1B38]">
                      {formatDH(selectedEmployee.salaire_brut_base)}
                    </div>
                  </div>
                  <div>
                    <span className="text-[#546A8E]">{t('emp.netEst')}</span>
                    <div className="font-mono font-bold text-emerald-800">
                      {formatDH(selectedEmployee.salaire_net_base)}
                    </div>
                  </div>
                  <div>
                    <span className="text-[#546A8E]">{t('emp.cnssNum')}</span>
                    <div className="font-mono text-[#1C2E4F]">{selectedEmployee.numero_cnss || t('emp.notProvided')}</div>
                  </div>
                  <div>
                    <span className="text-[#546A8E]">{t('emp.hourlyCost')}</span>
                    <div className="font-mono text-[#1C2E4F]">{selectedEmployee.hourly_cost} DH/{t('common.hours')}</div>
                  </div>
                </div>

                <div className="pt-2 border-t border-[#CFDDED] text-[11px]">
                  <span className="text-[#546A8E]">{t('emp.bankRib')} </span>
                  <span className="font-mono text-[#1C2E4F]">{selectedEmployee.rib || t('emp.notProvided')}</span>
                </div>
              </div>

              {/* Automatic Change History */}
              <div className="space-y-2 pt-2">
                <div className="text-xs font-semibold text-[#0D1B38] flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-[#0284C7]" />
                  <span>{t('emp.historyTitle')}</span>
                </div>

                <div className="space-y-2 max-h-40 overflow-y-auto pe-1">
                  {employeeHistory
                    .filter((h) => h.employee_id === selectedEmployee.id)
                    .map((h) => (
                      <div key={h.id} className="p-2.5 bg-[#E6EEF8] rounded-xl border border-[#CFDDED] text-xs">
                        <div className="flex items-center justify-between text-[11px] text-[#546A8E]">
                          <span className="font-medium capitalize text-[#0369A1]">{h.type}</span>
                          <span>{h.date_effet}</span>
                        </div>
                        <div className="mt-1 text-[#1C2E4F]">
                          <span className="line-through text-[#6B80A3] me-2">{h.ancienne_valeur}</span>
                          <span className="font-semibold text-emerald-700">→ {h.nouvelle_valeur}</span>
                        </div>
                        <div className="text-[11px] text-[#546A8E] italic mt-0.5">{h.motif}</div>
                      </div>
                    ))}
                  {employeeHistory.filter((h) => h.employee_id === selectedEmployee.id).length === 0 && (
                    <div className="text-xs text-[#627799] py-2 text-center">{t('emp.noHistory')}</div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="py-16 text-center text-[#627799] text-xs">
              {t('emp.selectPrompt')}
            </div>
          )}
        </div>
      </div>

      {/* Modal: New Employee */}
      {isNewModalOpen && (
        <div className="fixed inset-0 ios-sheet-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
          <div className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-lg w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="sm:hidden w-10 h-1 rounded-full bg-[#B8CAE2] mx-auto -mt-1" />
            <div className="flex items-center justify-between border-b border-[#DAE5F2] pb-3">
              <h3 className="text-base font-bold text-[#0D1B38] tracking-tight">{t('emp.modalNewTitle')}</h3>
              <button
                type="button"
                onClick={() => setIsNewModalOpen(false)}
                className="w-8 h-8 rounded-full bg-[#E5EDF8] hover:bg-[#DAE5F4] text-[#546A8E] hover:text-[#0D1B38] active:scale-[0.93] flex items-center justify-center transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateEmployee(e)} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.lastName')}</label>
                  <input
                    type="text"
                    required
                    value={formData.nom}
                    onChange={(e) => setFormData({ ...formData, nom: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.firstName')}</label>
                  <input
                    type="text"
                    required
                    value={formData.prenom}
                    onChange={(e) => setFormData({ ...formData, prenom: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.email')}</label>
                  <input
                    type="email"
                    required
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.phone')}</label>
                  <input
                    type="text"
                    value={formData.telephone}
                    onChange={(e) => setFormData({ ...formData, telephone: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.cin')}</label>
                  <input
                    type="text"
                    value={formData.cin}
                    onChange={(e) => setFormData({ ...formData, cin: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.cnss')}</label>
                  <input
                    type="text"
                    value={formData.numero_cnss}
                    onChange={(e) => setFormData({ ...formData, numero_cnss: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.role')}</label>
                  <input
                    type="text"
                    value={formData.poste}
                    onChange={(e) => setFormData({ ...formData, poste: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.dept')}</label>
                  <select
                    value={formData.departement}
                    onChange={(e) => setFormData({ ...formData, departement: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  >
                    {departments.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.contractType')}</label>
                  <select
                    value={formData.type_contrat}
                    onChange={(e) => setFormData({ ...formData, type_contrat: e.target.value as ContractType })}
                    className="w-full p-2.5 ios-input"
                  >
                    <option value="CDI">CDI</option>
                    <option value="CDD">CDD</option>
                    <option value="Stage">Stage</option>
                    <option value="Freelance">Freelance</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.baseGross')}</label>
                  <input
                    type="number"
                    min={0}
                    value={formData.salaire_brut_base}
                    onChange={(e) => setFormData({ ...formData, salaire_brut_base: Number(e.target.value) })}
                    className="w-full p-2.5 ios-input font-mono"
                  />
                </div>
              </div>

              {formData.type_contrat === 'CDD' && (
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.cddEnd')}</label>
                  <input
                    type="date"
                    value={formData.date_fin_contrat}
                    onChange={(e) => setFormData({ ...formData, date_fin_contrat: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
              )}

              <div>
                <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.rib')}</label>
                <input
                  type="text"
                  placeholder="011 780 0000 000000000000 00"
                  value={formData.rib}
                  onChange={(e) => setFormData({ ...formData, rib: e.target.value })}
                  className="w-full p-2.5 ios-input font-mono"
                />
              </div>

              <div className="pt-3 border-t border-[#DAE5F2] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsNewModalOpen(false)}
                  className="px-4 py-2 min-h-[38px] ios-btn-secondary cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 min-h-[38px] ios-btn-primary flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t('emp.saveNewBtn')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Edit Employee */}
      {isEditModalOpen && selectedEmployee && (
        <div className="fixed inset-0 ios-sheet-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
          <div className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-lg w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="sm:hidden w-10 h-1 rounded-full bg-[#B8CAE2] mx-auto -mt-1" />
            <div className="flex items-center justify-between border-b border-[#DAE5F2] pb-3">
              <h3 className="text-base font-bold text-[#0D1B38] tracking-tight">
                {t('emp.modalEditTitle', { name: `${selectedEmployee.prenom} ${selectedEmployee.nom}` })}
              </h3>
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="w-8 h-8 rounded-full bg-[#E5EDF8] hover:bg-[#DAE5F4] text-[#546A8E] hover:text-[#0D1B38] active:scale-[0.93] flex items-center justify-center transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveEdit(e)} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.firstName')}</label>
                  <input
                    type="text"
                    required
                    value={editData.prenom || ''}
                    onChange={(e) => setEditData({ ...editData, prenom: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.lastName')}</label>
                  <input
                    type="text"
                    required
                    value={editData.nom || ''}
                    onChange={(e) => setEditData({ ...editData, nom: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.email')}</label>
                  <input
                    type="email"
                    required
                    value={editData.email || ''}
                    onChange={(e) => setEditData({ ...editData, email: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.phone')}</label>
                  <input
                    type="text"
                    value={editData.telephone || ''}
                    onChange={(e) => setEditData({ ...editData, telephone: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.role')}</label>
                  <input
                    type="text"
                    value={editData.poste || ''}
                    onChange={(e) => setEditData({ ...editData, poste: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.dept')}</label>
                  <select
                    value={editData.departement || 'Technique'}
                    onChange={(e) => setEditData({ ...editData, departement: e.target.value })}
                    className="w-full p-2.5 ios-input"
                  >
                    {departments.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.contractType')}</label>
                  <select
                    value={editData.type_contrat || 'CDI'}
                    onChange={(e) => setEditData({ ...editData, type_contrat: e.target.value as ContractType })}
                    className="w-full p-2.5 ios-input"
                  >
                    <option value="CDI">CDI</option>
                    <option value="CDD">CDD</option>
                    <option value="Stage">Stage</option>
                    <option value="Freelance">Freelance</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">Statut</label>
                  <select
                    value={editData.statut || 'actif'}
                    onChange={(e) => setEditData({ ...editData, statut: e.target.value as EmployeeStatus })}
                    className="w-full p-2.5 ios-input"
                  >
                    <option value="actif">{t('emp.status.actif')}</option>
                    <option value="suspendu">{t('emp.status.suspendu')}</option>
                    <option value="sorti">{t('emp.status.sorti')}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.grossLabel')}</label>
                  <input
                    type="number"
                    min={0}
                    value={editData.salaire_brut_base ?? 0}
                    onChange={(e) => setEditData({ ...editData, salaire_brut_base: Number(e.target.value) })}
                    className="w-full p-2.5 ios-input font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.netEst')}</label>
                  <input
                    type="number"
                    min={0}
                    value={editData.salaire_net_base ?? 0}
                    onChange={(e) => setEditData({ ...editData, salaire_net_base: Number(e.target.value) })}
                    className="w-full p-2.5 ios-input font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[#3B4F73] mb-1 font-medium">{t('emp.field.reason')}</label>
                <input
                  type="text"
                  required
                  placeholder={t('emp.field.reasonPlaceholder')}
                  value={editMotif}
                  onChange={(e) => setEditMotif(e.target.value)}
                  className="w-full p-2.5 ios-input"
                />
              </div>

              <div className="pt-3 border-t border-[#DAE5F2] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 min-h-[38px] ios-btn-secondary cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 min-h-[38px] ios-btn-primary flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t('emp.saveEditBtn')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirm Delete Employee */}
      {confirmDeleteEmp && (
        <div className="fixed inset-0 ios-sheet-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4 z-50">
          <div className="ios-sheet rounded-t-[28px] sm:rounded-[26px] max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#DAE5F2] pb-3">
              <h3 className="text-base font-bold text-[#0D1B38]">Supprimer l’employé</h3>
              <button
                type="button"
                onClick={() => setConfirmDeleteEmp(null)}
                className="w-8 h-8 rounded-full bg-[#E5EDF8] text-[#546A8E] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#546A8E] leading-relaxed">
              Voulez-vous supprimer définitivement <strong className="text-[#0D1B38]">{confirmDeleteEmp.prenom} {confirmDeleteEmp.nom}</strong> ({confirmDeleteEmp.matricule}) ? Si l’employé a des bulletins de paie ou un compte utilisateur lié, utilisez plutôt la suspension.
            </p>
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteEmp(null)}
                className="px-4 py-2 min-h-[38px] ios-btn-secondary text-xs cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 min-h-[38px] rounded-[12px] bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Supprimer</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

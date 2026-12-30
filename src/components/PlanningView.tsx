/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { PlanningItem, PlanningPriority, PlanningStatus, PlanningType } from '../types';
import {
  CalendarDays,
  Clock,
  Edit3,
  MapPin,
  Plus,
  Search,
  Trash2,
  UserCheck,
  X,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';

const STATUS_BADGES: Record<PlanningStatus, string> = {
  planifié: 'bg-sky-50 text-sky-700 border-sky-200',
  'en cours': 'bg-amber-50 text-amber-700 border-amber-200',
  terminé: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  annulé: 'bg-rose-50 text-rose-700 border-rose-200',
};

const PRIORITY_BADGES: Record<PlanningPriority, string> = {
  basse: 'bg-slate-100 text-slate-600',
  normale: 'bg-blue-50 text-blue-700',
  haute: 'bg-orange-50 text-orange-700',
  urgente: 'bg-rose-100 text-rose-700',
};

const TYPE_LABELS: Record<PlanningType, string> = {
  intervention: 'Intervention',
  réunion: 'Réunion',
  livraison: 'Livraison',
  maintenance: 'Maintenance',
  tâche: 'Tâche',
};

export const PlanningView: React.FC = () => {
  const {
    planningItems,
    employees,
    clients,
    projects,
    addPlanningItem,
    updatePlanningItem,
    deletePlanningItem,
    hasUserPermission,
  } = useApp();

  const canManage = hasUserPermission('manage_planning');

  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PlanningItem | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<PlanningItem | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const todayStr = new Date().toISOString().split('T')[0];

  const [formData, setFormData] = useState<{
    titre: string;
    description: string;
    type: PlanningType;
    date: string;
    heure_debut: string;
    heure_fin: string;
    employee_id: string;
    client_id: string;
    project_id: string;
    lieu: string;
    priorite: PlanningPriority;
    statut: PlanningStatus;
  }>({
    titre: '',
    description: '',
    type: 'intervention',
    date: todayStr,
    heure_debut: '09:00',
    heure_fin: '11:00',
    employee_id: employees[0]?.id || 'EMP-001',
    client_id: '',
    project_id: '',
    lieu: '',
    priorite: 'normale',
    statut: 'planifié',
  });

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, `${e.prenom} ${e.nom}`])), [employees]);
  const clientMap = useMemo(() => new Map(clients.map((c) => [c.id, c.raison_sociale])), [clients]);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.nom_systeme])), [projects]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...planningItems]
      .filter((item) => {
        if (dateFilter && item.date !== dateFilter) return false;
        if (employeeFilter !== 'all' && item.employee_id !== employeeFilter) return false;
        if (statusFilter !== 'all' && item.statut !== statusFilter) return false;
        if (typeFilter !== 'all' && item.type !== typeFilter) return false;
        if (q) {
          const empName = (empMap.get(item.employee_id) || '').toLowerCase();
          const cliName = (item.client_id ? clientMap.get(item.client_id) || '' : '').toLowerCase();
          const hay = `${item.titre} ${item.description || ''} ${item.lieu || ''} ${empName} ${cliName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => `${a.date} ${a.heure_debut}`.localeCompare(`${b.date} ${b.heure_debut}`));
  }, [planningItems, dateFilter, employeeFilter, statusFilter, typeFilter, search, empMap, clientMap]);

  const stats = useMemo(() => {
    return {
      total: planningItems.length,
      today: planningItems.filter((p) => p.date === todayStr && p.statut !== 'annulé').length,
      inProgress: planningItems.filter((p) => p.statut === 'en cours').length,
      completed: planningItems.filter((p) => p.statut === 'terminé').length,
    };
  }, [planningItems, todayStr]);

  const openCreateModal = () => {
    setEditingItem(null);
    setFormError(null);
    setFormData({
      titre: '',
      description: '',
      type: 'intervention',
      date: dateFilter || todayStr,
      heure_debut: '09:00',
      heure_fin: '11:00',
      employee_id: employees[0]?.id || 'EMP-001',
      client_id: '',
      project_id: '',
      lieu: '',
      priorite: 'normale',
      statut: 'planifié',
    });
    setIsModalOpen(true);
  };

  const openEditModal = (item: PlanningItem) => {
    setEditingItem(item);
    setFormError(null);
    setFormData({
      titre: item.titre,
      description: item.description || '',
      type: item.type,
      date: item.date,
      heure_debut: item.heure_debut,
      heure_fin: item.heure_fin,
      employee_id: item.employee_id,
      client_id: item.client_id || '',
      project_id: item.project_id || '',
      lieu: item.lieu || '',
      priorite: item.priorite,
      statut: item.statut,
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!formData.titre.trim() || !formData.date || !formData.employee_id) {
      setFormError('Le titre, la date et le collaborateur sont obligatoires.');
      return;
    }
    if (formData.heure_fin < formData.heure_debut) {
      setFormError('L’heure de fin doit être supérieure ou égale à l’heure de début.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        ...formData,
        titre: formData.titre.trim(),
        description: formData.description.trim(),
        lieu: formData.lieu.trim(),
        client_id: formData.client_id || undefined,
        project_id: formData.project_id || undefined,
      };
      const res = editingItem
        ? await updatePlanningItem(editingItem.id, payload)
        : await addPlanningItem(payload);
      if (!res.success) {
        setFormError(res.error || 'Erreur lors de l’enregistrement.');
        return;
      }
      setIsModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickStatus = async (item: PlanningItem, nextStatus: PlanningStatus) => {
    await updatePlanningItem(item.id, { statut: nextStatus });
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    await deletePlanningItem(confirmDelete.id);
    setConfirmDelete(null);
  };

  return (
    <div className="space-y-5">
      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="devnapp-card p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B7294]">Total Créneaux</p>
          <p className="text-2xl font-bold text-[#0D1B38] mt-1">{stats.total}</p>
        </div>
        <div className="devnapp-card p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B7294]">Aujourd’hui</p>
          <p className="text-2xl font-bold text-[#0284C7] mt-1">{stats.today}</p>
        </div>
        <div className="devnapp-card p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B7294]">En cours</p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{stats.inProgress}</p>
        </div>
        <div className="devnapp-card p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B7294]">Terminés</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{stats.completed}</p>
        </div>
      </div>

      {/* Filters & Action Bar */}
      <div className="devnapp-card p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative min-w-[200px] flex-1 max-w-xs">
            <Search className="w-4 h-4 text-[#5B7294] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher un créneau, lieu, client..."
              className="devnapp-input w-full pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="devnapp-input px-3 py-2 text-xs"
          />
          <select
            value={employeeFilter}
            onChange={(e) => setEmployeeFilter(e.target.value)}
            className="devnapp-input px-3 py-2 text-xs"
          >
            <option value="all">Tous les collaborateurs</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.prenom} {emp.nom}
              </option>
            ))}
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="devnapp-input px-3 py-2 text-xs"
          >
            <option value="all">Tous les types</option>
            {(Object.keys(TYPE_LABELS) as PlanningType[]).map((tp) => (
              <option key={tp} value={tp}>
                {TYPE_LABELS[tp]}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="devnapp-input px-3 py-2 text-xs"
          >
            <option value="all">Tous les statuts</option>
            <option value="planifié">Planifié</option>
            <option value="en cours">En cours</option>
            <option value="terminé">Terminé</option>
            <option value="annulé">Annulé</option>
          </select>
          {(dateFilter || employeeFilter !== 'all' || statusFilter !== 'all' || typeFilter !== 'all' || search) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setDateFilter('');
                setEmployeeFilter('all');
                setStatusFilter('all');
                setTypeFilter('all');
              }}
              className="text-xs text-[#0284C7] hover:underline px-2 py-1"
            >
              Réinitialiser
            </button>
          )}
        </div>

        {canManage && (
          <button
            type="button"
            onClick={openCreateModal}
            className="devnapp-btn-primary px-4 py-2 text-xs font-semibold flex items-center gap-2 shrink-0"
          >
            <Plus className="w-4 h-4" />
            Planifier un créneau
          </button>
        )}
      </div>

      {/* Planning List */}
      <div className="devnapp-card overflow-hidden">
        {filteredItems.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#5B7294]">
            <CalendarDays className="w-8 h-8 mx-auto mb-2 text-[#94A3B8]" />
            Aucun créneau planifié pour ces critères.
          </div>
        ) : (
          <div className="divide-y divide-[#E2EAF5]">
            {filteredItems.map((item) => (
              <div
                key={item.id}
                className="p-4 hover:bg-[#F8FAFD] transition-colors flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-[#0D1B38]">{item.titre}</span>
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${STATUS_BADGES[item.statut]}`}>
                      {item.statut}
                    </span>
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${PRIORITY_BADGES[item.priorite]}`}>
                      {item.priorite}
                    </span>
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                      {TYPE_LABELS[item.type]}
                    </span>
                  </div>

                  {item.description && (
                    <p className="text-xs text-[#5B7294] line-clamp-2">{item.description}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#475569]">
                    <span className="inline-flex items-center gap-1 font-medium text-[#0D1B38]">
                      <CalendarDays className="w-3.5 h-3.5 text-[#0284C7]" />
                      {item.date}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                      {item.heure_debut} – {item.heure_fin}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5 text-[#64748B]" />
                      {empMap.get(item.employee_id) || item.employee_id}
                    </span>
                    {item.client_id && (
                      <span className="text-[#0284C7] font-medium">
                        Client : {clientMap.get(item.client_id) || item.client_id}
                      </span>
                    )}
                    {item.project_id && (
                      <span>Projet : {projectMap.get(item.project_id) || item.project_id}</span>
                    )}
                    {item.lieu && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-[#64748B]" />
                        {item.lieu}
                      </span>
                    )}
                  </div>
                </div>

                {canManage && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.statut === 'planifié' && (
                      <button
                        type="button"
                        onClick={() => void handleQuickStatus(item, 'en cours')}
                        className="px-2.5 py-1.5 text-[11px] font-medium rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200"
                      >
                        Démarrer
                      </button>
                    )}
                    {item.statut !== 'terminé' && item.statut !== 'annulé' && (
                      <button
                        type="button"
                        onClick={() => void handleQuickStatus(item, 'terminé')}
                        className="px-2.5 py-1.5 text-[11px] font-medium rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Terminer
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      className="p-1.5 rounded-lg text-[#475569] hover:text-[#0D1B38] hover:bg-slate-100"
                      title="Modifier"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(item)}
                      className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50"
                      title="Supprimer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-[#DCE6F3] w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E2EAF5]">
              <h3 className="text-sm font-bold text-[#0D1B38]">
                {editingItem ? 'Modifier le créneau' : 'Nouveau créneau de planning'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100 text-[#5B7294]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-3.5 text-xs">
              {formError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label className="block font-semibold text-[#334155] mb-1">Titre *</label>
                <input
                  type="text"
                  required
                  value={formData.titre}
                  onChange={(e) => setFormData({ ...formData, titre: e.target.value })}
                  className="devnapp-input w-full px-3 py-2"
                  placeholder="Ex: Installation serveur client"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={formData.date}
                    onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Début *</label>
                  <input
                    type="time"
                    required
                    value={formData.heure_debut}
                    onChange={(e) => setFormData({ ...formData, heure_debut: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Fin *</label>
                  <input
                    type="time"
                    required
                    value={formData.heure_fin}
                    onChange={(e) => setFormData({ ...formData, heure_fin: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Collaborateur *</label>
                  <select
                    required
                    value={formData.employee_id}
                    onChange={(e) => setFormData({ ...formData, employee_id: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                  >
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.prenom} {emp.nom} ({emp.poste})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Type</label>
                  <select
                    value={formData.type}
                    onChange={(e) => setFormData({ ...formData, type: e.target.value as PlanningType })}
                    className="devnapp-input w-full px-3 py-2"
                  >
                    {(Object.keys(TYPE_LABELS) as PlanningType[]).map((tp) => (
                      <option key={tp} value={tp}>
                        {TYPE_LABELS[tp]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Client (optionnel)</label>
                  <select
                    value={formData.client_id}
                    onChange={(e) => setFormData({ ...formData, client_id: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                  >
                    <option value="">Aucun client</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.raison_sociale}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Projet (optionnel)</label>
                  <select
                    value={formData.project_id}
                    onChange={(e) => setFormData({ ...formData, project_id: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                  >
                    <option value="">Aucun projet</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nom_systeme}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Priorité</label>
                  <select
                    value={formData.priorite}
                    onChange={(e) => setFormData({ ...formData, priorite: e.target.value as PlanningPriority })}
                    className="devnapp-input w-full px-3 py-2"
                  >
                    <option value="basse">Basse</option>
                    <option value="normale">Normale</option>
                    <option value="haute">Haute</option>
                    <option value="urgente">Urgente</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Statut</label>
                  <select
                    value={formData.statut}
                    onChange={(e) => setFormData({ ...formData, statut: e.target.value as PlanningStatus })}
                    className="devnapp-input w-full px-3 py-2"
                  >
                    <option value="planifié">Planifié</option>
                    <option value="en cours">En cours</option>
                    <option value="terminé">Terminé</option>
                    <option value="annulé">Annulé</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#334155] mb-1">Lieu</label>
                  <input
                    type="text"
                    value={formData.lieu}
                    onChange={(e) => setFormData({ ...formData, lieu: e.target.value })}
                    className="devnapp-input w-full px-3 py-2"
                    placeholder="Bureau / Client..."
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#334155] mb-1">Description / Notes</label>
                <textarea
                  rows={2}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  className="devnapp-input w-full px-3 py-2"
                  placeholder="Détails de l’intervention ou objectifs..."
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#DCE6F3] text-[#475569] hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="devnapp-btn-primary px-4 py-2 font-semibold disabled:opacity-60"
                >
                  {submitting ? 'Enregistrement...' : editingItem ? 'Mettre à jour' : 'Créer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-[#DCE6F3] w-full max-w-sm p-5 space-y-4 text-xs">
            <h4 className="text-sm font-bold text-[#0D1B38]">Supprimer ce créneau ?</h4>
            <p className="text-[#5B7294]">
              Voulez-vous vraiment supprimer <strong>{confirmDelete.titre}</strong> ({confirmDelete.date}) ?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-3.5 py-2 rounded-xl border border-[#DCE6F3] text-[#475569]"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="px-3.5 py-2 rounded-xl bg-rose-600 text-white font-semibold hover:bg-rose-700"
              >
                Supprimer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

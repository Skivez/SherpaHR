import { afterNextRender, Component, computed, ElementRef, inject, Injector, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Api } from './api';
import { AttentionOverview, AttentionReason, Comment, Context, Project, Task, TaskDetail, TaskStatus } from './models';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './app.html',
})
export class AppComponent {
  api = inject(Api);
  context = signal<Context | null>(null);
  projects = signal<Project[]>([]);
  project = signal<Project | null>(null);
  tasks = signal<Task[]>([]);
  attentionView = signal(false);
  attention = signal<AttentionOverview | null>(null);
  attentionFilter = signal<AttentionReason | ''>('');
  ownedActiveProjects = computed(() => this.projects().filter(p => !p.archived && p.owner_id === this.context()?.user.id));
  attentionTasks = computed(() => this.attention()?.tasks.filter(task => {
    const filter = this.attentionFilter();
    return !filter || task.reasons.includes(filter);
  }) ?? []);
  detail = signal<TaskDetail | null>(null);
  detailProject = computed(() => {
    const detail = this.detail();
    return detail ? this.projects().find(p => p.id === detail.project_id) : this.project();
  });
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  detailError = signal('');
  detailNotice = signal('');
  status = '';
  search = '';
  comment = '';
  creating = signal(false);
  draft = this.emptyDraft();
  private generation = 0;
  private detailGeneration = 0;
  private userGeneration = 0;
  private readonly injector = inject(Injector);
  private readonly drawer = viewChild<ElementRef<HTMLElement>>('drawer');
  private taskOpener: HTMLElement | null = null;
  readonly reasonLabels: Record<AttentionReason, string> = {
    blocked: 'Заблокирована',
    overdue: 'Срок истёк',
    unassigned_discussion: 'Без исполнителя · есть обсуждение',
  };
  readonly reasons: AttentionReason[] = ['blocked', 'overdue', 'unassigned_discussion'];
  readonly statuses: { value: TaskStatus; label: string }[] = [
    { value: 'open', label: 'Открыта' }, { value: 'in_progress', label: 'В работе' },
    { value: 'blocked', label: 'Заблокирована' }, { value: 'done', label: 'Готово' },
  ];

  constructor() { void this.load(); }

  async load(): Promise<void> {
    const generation = ++this.generation;
    this.loading.set(true);
    this.error.set('');
    this.closeDetail();
    try {
      const [context, projects] = await Promise.all([
        this.api.request<Context>('/context'), this.api.request<Project[]>('/projects'),
      ]);
      if (generation !== this.generation) return;
      this.context.set(context);
      this.projects.set(projects);
      if (this.ownedActiveProjects().length) {
        await this.selectAttention();
      } else if (projects[0]) {
        await this.selectProject(projects[0]);
      }
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  switchUser(value: string): void {
    ++this.userGeneration;
    this.api.userId = Number(value);
    this.attentionView.set(false);
    this.attention.set(null);
    this.project.set(null);
    this.projects.set([]);
    this.tasks.set([]);
    this.context.set(null);
    void this.load();
  }

  async selectProject(project: Project): Promise<void> {
    const generation = ++this.generation;
    this.loading.set(true);
    this.error.set('');
    this.attentionView.set(false);
    this.project.set(project);
    this.tasks.set([]);
    this.status = '';
    this.search = '';
    this.closeDetail();
    try {
      const tasks = await this.api.request<Task[]>(`/projects/${project.id}/tasks`);
      if (generation === this.generation) this.tasks.set(tasks);
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  selectAttention(): Promise<void> {
    this.attentionView.set(true);
    this.attention.set(null);
    this.attentionFilter.set('');
    this.project.set(null);
    this.tasks.set([]);
    this.closeDetail();
    return this.refreshAttention();
  }

  async refreshAttention(): Promise<void> {
    const generation = ++this.generation;
    this.loading.set(true);
    this.error.set('');
    try {
      const overview = await this.api.request<AttentionOverview>('/attention');
      if (generation === this.generation) this.attention.set(overview);
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  filteredTasks(): Task[] {
    return this.tasks().filter(task => (!this.status || task.status === this.status)
      && task.title.toLocaleLowerCase('ru').includes(this.search.toLocaleLowerCase('ru')));
  }

  async openTask(task: Pick<Task, 'id'>, event: Event): Promise<void> {
    const generation = ++this.detailGeneration;
    this.error.set('');
    this.detailError.set('');
    this.detailNotice.set('');
    this.taskOpener = event.currentTarget as HTMLElement;
    this.creating.set(false);
    this.detail.set(null);
    try {
      const detail = await this.api.request<TaskDetail>(`/tasks/${task.id}`);
      if (generation !== this.detailGeneration) return;
      this.detail.set(detail);
      this.comment = '';
      this.draft = {
        title: detail.title, description: detail.description, status: detail.status,
        assignee_id: detail.assignee_id,
        due_at: detail.due_at ? detail.due_at.slice(0, 16) : '',
      };
      this.focusDrawer(generation);
    } catch (error) {
      if (generation === this.detailGeneration) this.fail(error);
    }
  }

  closeDetail(restoreFocus = false): void {
    ++this.detailGeneration;
    this.detail.set(null);
    this.creating.set(false);
    this.comment = '';
    this.detailError.set('');
    this.detailNotice.set('');
    if (restoreFocus && this.taskOpener?.isConnected) this.taskOpener.focus();
    this.taskOpener = null;
  }

  createTask(event: Event): void {
    this.closeDetail();
    this.taskOpener = event.currentTarget as HTMLElement;
    this.draft = this.emptyDraft();
    this.creating.set(true);
    this.focusDrawer(this.detailGeneration);
  }

  private focusDrawer(generation: number): void {
    afterNextRender(() => {
      if (generation === this.detailGeneration) this.drawer()?.nativeElement.focus();
    }, { injector: this.injector });
  }

  async saveTask(): Promise<void> {
    const project = this.detailProject();
    if (!project || project.archived || this.saving()) return;
    const userGeneration = this.userGeneration;
    const generation = this.detailGeneration;
    const existing = this.detail();
    this.saving.set(true);
    this.detailError.set('');
    this.detailNotice.set('');
    try {
      const { due_at: dueInput, ...fields } = this.draft;
      const dueChanged = !existing || dueInput !== (existing.due_at?.slice(0, 16) ?? '');
      const data = {
        ...fields,
        ...(dueChanged ? { due_at: dueInput ? `${dueInput}:00Z` : null } : {}),
        ...(existing ? { version: existing.version } : {}),
      };
      const task = await this.api.request<Task>(existing ? `/tasks/${existing.id}` : `/projects/${project.id}/tasks`, existing ? 'PATCH' : 'POST', data);
      if (userGeneration !== this.userGeneration) return;
      if (!existing) this.projects.update(list => list.map(p => p.id === project.id ? { ...p, task_count: p.task_count + 1 } : p));
      if (this.project()?.id === project.id) {
        this.tasks.update(list => list.some(t => t.id === task.id) ? list.map(t => t.id === task.id ? task : t) : [...list, task]);
      }
      if (this.attentionView()) void this.refreshAttention();
      if (generation === this.detailGeneration) {
        // Saving fields must not erase a comment the user has not sent yet.
        this.detail.set({ ...task, comments: existing?.comments ?? [] });
        this.creating.set(false);
        this.draft = {
          title: task.title, description: task.description, status: task.status,
          assignee_id: task.assignee_id, due_at: task.due_at?.slice(0, 16) ?? '',
        };
        this.detailNotice.set('Задача сохранена');
      }
    } catch (error) { if (generation === this.detailGeneration) this.detailError.set(this.errorMessage(error)); }
    finally { this.saving.set(false); }
  }

  async addComment(): Promise<void> {
    const task = this.detail();
    if (!task || this.detailProject()?.archived || this.saving()) return;
    const userGeneration = this.userGeneration;
    const generation = this.detailGeneration;
    this.saving.set(true);
    this.detailError.set('');
    this.detailNotice.set('');
    try {
      const comment = await this.api.request<Comment>(`/tasks/${task.id}/comments`, 'POST', { body: this.comment });
      if (userGeneration !== this.userGeneration) return;
      if (this.attentionView()) void this.refreshAttention();
      if (generation !== this.detailGeneration) return;
      // Refresh only the discussion: fields may contain unsaved user edits.
      this.detail.update(current => current ? { ...current, comments: [...current.comments, comment] } : current);
      this.comment = '';
      this.detailNotice.set('Комментарий добавлен');
    } catch (error) { if (generation === this.detailGeneration) this.detailError.set(this.errorMessage(error)); }
    finally { this.saving.set(false); }
  }

  statusLabel(status: string): string { return this.statuses.find(s => s.value === status)?.label ?? status; }
  userName(id: number | null): string { return this.context()?.users.find(u => u.id === id)?.name ?? 'Не назначен'; }
  private fail(error: unknown): void { this.error.set(this.errorMessage(error)); }
  private errorMessage(error: unknown): string { return error instanceof Error ? error.message : 'Не удалось выполнить запрос'; }
  private emptyDraft(): { title: string; description: string; status: TaskStatus; assignee_id: number | null; due_at: string } {
    return { title: '', description: '', status: 'open', assignee_id: null, due_at: '' };
  }
}

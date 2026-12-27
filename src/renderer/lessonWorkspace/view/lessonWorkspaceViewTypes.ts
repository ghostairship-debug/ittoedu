import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { GlxImportSource } from '../../../shared/workbench/glxDesktop'
import type { ReactNode } from 'react'
import type { LessonProject, LessonWorkspace } from '../../../shared/lessonWorkspace'
import type { LessonDesktopRequest, LessonDesktopResult, LessonDirectoryEntry, WorkspaceFolderSelection } from '../../../shared/lessonDesktopContract'
import type { RecoverableDocumentFilePort } from '../../documentFiles/documentFileSession'
import type { SaveDirectoryContext } from '../../../shared/workbench/desktop'
import type { DocumentTabsController, ActiveDocumentTarget } from '../controller/useDocumentTabsController'
export interface LessonWorkspaceViewProps {
  onActiveDocumentChange?: import('../LessonWorkspaceShell').LessonWorkspaceShellProps['onActiveDocumentChange']
  workspaceFiles?: WorkspaceFilesAPI;
  state: {
    workspace: string | null;
    standalone: boolean;
    recent: string[];
    selectedDirectory: string | null;
    lessons: LessonWorkspace[];
    lesson: LessonWorkspace | null;
    name: string;
    creating: boolean;
    error: string | null;
    busy: boolean;
    openingFile?: LessonDirectoryEntry;
    importingCourse: boolean;
    treeVersion: number;
    explorerOpen: boolean;
    mobilePane: "navigation" | "chat" | "workbench";
    projects: LessonProject[];
    activeDirectory:
      | { kind: "workspace" }
      | { kind: "project"; project: LessonProject }
      | null;
    projectFolder: string | null;
    projectName: string;
    projectNotice: string | null;
  };
  actions: {
    dismissError(): void;
    backgroundOpen(): void;
    run(action: () => Promise<void>): Promise<void>;
    openWorkspace(directory?: string | WorkspaceFolderSelection, create?: boolean, onOpened?: () => void): Promise<void>;
    removeWorkspace(directory: string): Promise<void>;
    activate(
      lesson: LessonWorkspace,
    ): Promise<void>;
    createLesson(): Promise<void>;
    createOffice(format: import('../../../shared/workbench/officeFiles').OfficeFormat, name?: string): Promise<boolean>;
    openFile(entry: LessonDirectoryEntry): Promise<void>;
    newStandaloneProject(): Promise<boolean>;
    newCourse(title?: string): Promise<boolean>;
    importGlx(source?: GlxImportSource | { name: string; bytes: Uint8Array }): Promise<boolean>;
    prepareGlxSource(source: GlxImportSource): Promise<GlxImportSource | undefined>;
    cancelImportGlx(): void;
    setSelectedDirectory(value: string | null): void;
    setName(value: string): void;
    setCreating(value: boolean): void;
    refreshTree(): void;
    setExplorerOpen(value: boolean): void;
    setMobilePane(value: "navigation" | "chat" | "workbench"): void;
    createLessonProject(): Promise<void>;
    removeProject(project: LessonProject): Promise<void>;
    pickProjectFolder(): Promise<void>;
    cancelProjectPick(): void;
    openDirectoryContext(
      target:
        | { kind: "workspace" }
        | { kind: "project"; project: LessonProject },
    ): void;
    setProjectName(value: string): void;
    setProjectNotice(value: string | null): void;
  };
  operation(request: LessonDesktopRequest): Promise<LessonDesktopResult>;
  documentPort: RecoverableDocumentFilePort;
  onSaveDirectoryChange?(directory: SaveDirectoryContext | null): void;
  toolbarExtras?: ReactNode;
  tabs: DocumentTabsController;
  renderAssistant?(root: string | null, documentTarget: ActiveDocumentTarget | undefined, drainDocuments: (documentIds?: readonly string[]) => Promise<boolean>, lesson: LessonWorkspace | null): ReactNode;
  renderMaterial?(path: string, lesson: LessonWorkspace | null): ReactNode;
  renderMaterials?(lesson: LessonWorkspace): ReactNode;
}


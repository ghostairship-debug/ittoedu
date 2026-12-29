// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { MediaCapabilityService } from '../../src/main/workbench/media/MediaCapabilityService';
import { editDocx } from '../../src/main/workbench/office/docxContent';
import { inspectPptx } from '../../src/main/workbench/office/pptxContent';
import { OfficePackage } from '../../src/main/workbench/office/officePackage';
import { mergeReturnedPptx } from '../../src/main/workbench/office/officeDraftMerge';
import { bindSchedule } from '../../src/core/v2/guolingLinkage';
import { buildToc, parseProject } from '../../src/core/v2/guolingProject';
import { ExternalMcpService } from '../../src/main/workbench/external/ExternalMcpService';
import type { EmbeddedWorkbookResult } from '../../src/shared/workbench/embeddedWorkbook';

function zipParts(parts: Record<string, string>) {
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])));
}

function makeDocxWithTableCell(cellParagraphInnerXml: string) {
  return new OfficePackage(zipParts({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p>${cellParagraphInnerXml}</w:p></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>`,
  }));
}

function makePptxLayoutWithoutPh() {
  return new OfficePackage(zipParts({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp></p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
    'ppt/slideLayouts/slideLayout1.xml': `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="LayoutTitle"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp></p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    'ppt/slideMasters/slideMaster1.xml': `<?xml version="1.0" encoding="UTF-8"?><p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldMaster>`,
  }));
}

function makeRenumberedPptx(slide1Part: string, slide2Part: string, slide1Target: string, slide1BodyXml: string, rel1Target: string) {
  return zipParts({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/${slide1Part}"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/${slide2Part}"/></Relationships>`,
    [`ppt/slides/${slide1Part}`]: `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${slide1BodyXml}</p:spTree></p:cSld></p:sld>`,
    [`ppt/slides/_rels/${slide1Part}.rels`]: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${rel1Target}"/></Relationships>`,
    [`ppt/slides/${slide2Part}`]: `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="${slide1Target}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/></p:sp></p:spTree></p:cSld></p:sld>`,
    'ppt/media/img1.png': 'png-v1',
    'ppt/media/img2.png': 'png-v2',
  });
}

describe('Batch G fixes', () => {
  it('retries local speech discovery after a transient load rejection', async () => {
    const service = new MediaCapabilityService([{
      kind: 'speech',
      submit: async () => { throw new Error('unused'); },
      cancelRun: async () => undefined,
    }]);
    let calls = 0;
    service.beginRun('run-1', {
      writable: true,
      loadLocalSpeech: async () => {
        if (++calls === 1) throw new Error('temporary helper failure');
        return {
          capability: {
            kind: 'speech', route: 'windows-local', model: 'Windows.SystemSpeech', verified: true, billing: 'local',
            speech: { voices: ['default'], defaultVoice: 'default', formats: ['wav'], defaultFormat: 'wav' },
          },
        };
      },
    });
    await expect(service.discover('run-1')).rejects.toThrow('temporary helper failure');
    const result = await service.discover('run-1');
    expect(calls).toBe(2);
    expect(result.find(item => item.kind === 'speech' && item.engine === 'local')).toMatchObject({
      model: 'Windows.SystemSpeech',
      route: 'windows-local',
    });
  });

  it('rejects docx tableCell edits on paragraphs with tracked revisions or special breaks', () => {
    const pkg = makeDocxWithTableCell('<w:ins w:id="1"><w:r><w:t>修订文字</w:t></w:r></w:ins>');
    expect(() => editDocx(pkg, {
      format: 'docx', operation: 'edit',
      edits: [{ type: 'tableCell', table: 0, row: 0, column: 0, text: '覆盖内容' }],
    })).toThrow(/修订或特殊换行结构/);
  });

  it('does not crash when PPTX placeholder lookup returns undefined before checking master', () => {
    const pkg = makePptxLayoutWithoutPh();
    // Remove <p:ph> from layout shape inside XML? Simpler: verify layout without crash when matched shape has no ph.
    const layout = pkg.xml('ppt/slideLayouts/slideLayout1.xml');
    const ph = layout.getElementsByTagNameNS('http://schemas.openxmlformats.org/presentationml/2006/main', 'ph')[0];
    // Give slide shape a matching type with no layout ph -> breaks cleanly instead of crashing.
    expect(ph).toBeTruthy();
    const inspected = inspectPptx(pkg);
    expect(inspected.slides[0]!.shapes[0]!.frame).toBeUndefined();
    // Also exercise undefined placeholder branch directly:
    const sld = pkg.xml('ppt/slides/slide1.xml');
    sld.getElementsByTagNameNS('http://schemas.openxmlformats.org/presentationml/2006/main', 'ph')[0]!.removeAttribute('idx');
    const layoutMaster = pkg.xml('ppt/slideLayouts/slideLayout1.xml');
    layoutMaster.getElementsByTagNameNS('http://schemas.openxmlformats.org/presentationml/2006/main', 'ph')[0]!.removeAttribute('idx');
    expect(() => inspectPptx(pkg)).not.toThrow();
  });

  it('detects existing workbook case-insensitively in bindSchedule', () => {
    const pages = [{ id: 'p1', title: '一', path: 'p1.html', width: 800, height: 600 }];
    const project = parseProject({
      manifest: { schemaVersion: 2, projectId: 'bg', title: 'BG', entry: 'p1.html', encryption: 'device' },
      deck: { pages, toc: buildToc(pages), navigation: 'linear' },
      canvas: { blocks: [], cameras: [], states: [] },
      bindings: { links: [] },
      files: { 'p1.html': '<p data-field="t">x</p>', 'Data/Plan.xlsx': new Uint8Array([1, 2, 3]) },
    });
    const book = {
      snapshot: { bytes: new Uint8Array([1, 2, 3]), binding: { fileVersion: 'mismatch' } },
    } as unknown as EmbeddedWorkbookResult;
    expect(() => bindSchedule(project, 'data/plan.xlsx', book,
      { sheet: 'S1', keyColumn: 'K', keyValue: '1' },
      [{ id: 'l1', to: { path: 'p1.html', field: 't' }, valueColumn: 'V' }]))
      .toThrow('已有原件请换表');
    expect(Object.keys(project.files)).toEqual(['p1.html', 'Data/Plan.xlsx']);
  });

  it('checks renamed slide relationship inputs against the mapped latest part in mergeReturnedPptx', () => {
    const pic = (id: string) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/></p:blipFill><p:spPr/></p:pic>`;
    const base = makeRenumberedPptx('slide1.xml', 'slide2.xml', 'Other', pic('2'), '../media/img1.png');
    const local = makeRenumberedPptx('slide1.xml', 'slide2.xml', 'Other', pic('2') + pic('3'), '../media/img1.png');
    // Latest swaps part names (slide 256 now lives at slide2.xml) and retargets rId1 to img2.png!
    const incoming = makeRenumberedPptx('slide2.xml', 'slide1.xml', 'Other', pic('2'), '../media/img2.png');
    expect(() => mergeReturnedPptx(base, local, incoming)).toThrow('新引用的现有关联目标已改变');
  });

  it('stops newly bound runId when prepareTaskSkills rejects during ExternalMcpService.openSession', async () => {
    const stop = vi.fn(async () => undefined);
    const releaseRun = vi.fn();
    const service = new ExternalMcpService({
      transportToken: 'tok',
      settings: { read: async () => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask' }), update: async p => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask', ...p }) },
      conversations: {
        readWorkspace: async id => ({ workspaceId: id, rootPath: process.cwd(), managed: false, authorization: 'opened', revision: 1, createdAt: 1, updatedAt: 1 }) as never,
        listWorkspaces: async () => [{ workspaceId: 'ws', rootPath: process.cwd(), managed: false, authorization: 'opened', revision: 1, createdAt: 1, updatedAt: 1 }] as never,
        listConversations: async () => [],
        createConversation: async () => { throw new Error('unused'); },
        updateConversation: async () => { throw new Error('unused'); },
      },
      workspaceRoot: async root => root,
      uiState: async () => null,
      registry: { list: () => [], get: () => { throw new Error('unused'); }, findOpenFile: () => undefined } as never,
      files: { releaseRun, execute: async () => { throw new Error('unused'); }, preflightMutation: async () => { throw new Error('unused'); } } as never,
      gateway: {
        supportsLocalHtmlPreview: () => false,
        subscribeCatalogChanges: () => () => undefined,
        ordinaryTools: () => [],
        beginRun: async () => undefined,
        stop,
        prepareTaskSkills: async () => { throw new Error('skill prep boom'); },
        setInitialToolProfile: () => undefined,
        runIdsForDocument: () => [],
      } as never,
      confirm: async () => false,
      appendEvent: async () => undefined,
      managedConversation: {
        workspaceId: 'ws', conversationId: 'conv', linkRun: async () => 'conv',
        worker: { parentRunId: 'parent', jobId: 'job', taskId: 'task', cwd: process.cwd() },
      },
    });
    service['state'] = 'running';
    service['managedActive'] = true;
    service['managedTask'] = { taskId: 't', documents: [], skills: ['missing'] };
    await expect(service['openSession']({ name: 'test', version: '1.0' }, service['sessionGeneration'])).rejects.toThrow('skill prep boom');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(releaseRun).toHaveBeenCalledTimes(1);
  });

  it('does not release another session workingCopy inside stopForDocument', async () => {
    const release = vi.fn(async () => undefined);
    const stopRunDocument = vi.fn(async () => undefined);
    const service = new ExternalMcpService({
      transportToken: 'tok',
      settings: { read: async () => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask' }), update: async p => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask', ...p }) },
      conversations: {
        readWorkspace: async () => null, listWorkspaces: async () => [],
        listConversations: async () => [], createConversation: async () => { throw new Error('unused'); }, updateConversation: async () => { throw new Error('unused'); },
      },
      workspaceRoot: async root => root, uiState: async () => null,
      registry: { list: () => [], get: () => { throw new Error('unused'); }, findOpenFile: () => undefined } as never,
      files: { releaseRun: () => undefined } as never,
      gateway: {
        supportsLocalHtmlPreview: () => false,
        subscribeCatalogChanges: () => () => undefined,
        ordinaryTools: () => [],
        runIdsForDocument: () => ['run-a'],
        stopRunDocument,
      } as never,
      confirm: async () => false,
      appendEvent: async () => undefined,
    });
    const sessionA = { sessionId: 'a', runId: 'run-a', stopped: false, listChanged: false, notices: [] };
    service['sessions'].set('a', sessionA as never);
    service['workingCopy'] = { runId: 'run-b', documentId: 'doc-1', copy: { release }, session: {} as never, writable: true } as never;
    await service.stopForDocument('doc-1');
    expect(stopRunDocument).toHaveBeenCalledWith('run-a', 'doc-1');
    expect(release).not.toHaveBeenCalled();
  });
});

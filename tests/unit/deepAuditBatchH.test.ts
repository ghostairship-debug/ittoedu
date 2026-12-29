// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildToc, parseProject } from '../../src/core/v2/guolingProject';
import { originals, prepareExternalMerge } from '../../src/main/workbench/glx/glxExternalMerge';

describe('Batch H: glxExternalMerge remap completeness', () => {
  it('remaps renamed section/state background images and scheduleGroup paths', () => {
    const pages = [{ id: 'p1', title: '一', path: 'p1.html', width: 800, height: 600, chapterPath: ['第一章'] }];
    const bgBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const bookBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4]);
    const project = parseProject({
      manifest: { schemaVersion: 2, projectId: 'bh', title: 'BH', entry: 'p1.html', encryption: 'device' },
      deck: {
        pages, toc: buildToc(pages), navigation: 'linear',
        sections: [{ depth: 1, pageIds: ['p1'], background: { image: 'media/old-bg.png' } }],
      },
      canvas: {
        blocks: [], cameras: [],
        states: [{ id: 's1', pageId: 'p1', name: '初始', background: { image: 'media/old-bg.png' }, initial: true }],
      },
      bindings: {
        links: [],
        scheduleGroups: [{
          sourceId: 'src-1', path: 'data/old-plan.xlsx', sheet: 'S1', keyColumn: 'ID', keyValue: '1',
          members: [{ path: 'data/old-plan.xlsx', field: 'title', column: 'Title' }],
        }],
      },
      files: {
        'p1.html': '<p>hello</p>',
        'media/old-bg.png': bgBytes,
        'data/old-plan.xlsx': bookBytes,
      },
    });
    const base = originals(project);
    const incoming = { ...base };
    delete incoming['media/old-bg.png'];
    delete incoming['data/old-plan.xlsx'];
    incoming['media/new-bg.png'] = bgBytes;
    incoming['data/new-plan.xlsx'] = bookBytes;

    const plan = prepareExternalMerge({ sessionId: 'sess', revision: 1, project, base, incoming });
    const decisions = plan.review.items.map(item => ({ id: item.id, choice: 'returned' as const }));
    const { project: merged } = plan.apply(decisions);

    expect(merged.deck.sections![0]!.background.image).toBe('media/new-bg.png');
    expect(merged.canvas.states[0]!.background!.image).toBe('media/new-bg.png');
    expect(merged.bindings.scheduleGroups![0]!.path).toBe('data/new-plan.xlsx');
    expect((merged.bindings.scheduleGroups![0]!.members[0] as { path: string }).path).toBe('data/new-plan.xlsx');
  });
});

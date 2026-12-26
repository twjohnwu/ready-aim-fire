import { describe, expect, it } from 'vitest';
import { imports } from './sheet';

describe('the reading of ui.css', () => {
  it('leaves out an import that is in a comment', () => {
    const entry = "/* first\n@import './css/old.css';\n*/\n@import './css/base.css';\n/* @import './css/off.css'; */\n";
    expect(imports(entry)).toEqual(['./css/base.css']);
  });
});

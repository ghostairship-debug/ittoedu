// Windows x64. Pin the official CPython release, PyPI wheels and sherpa-onnx
// release asset together. The worker also uses NumPy to convert samples to PCM.
export type KokoroPackage = {
  kind: 'python' | 'wheel' | 'model'
  name: string
  url: string
  bytes: number
  sha256: string
}

export const kokoroPackages: readonly KokoroPackage[] = [
  {
    kind: 'python', name: 'python-3.14.11-embed-amd64.zip',
    url: 'https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip',
    bytes: 12_663_205, sha256: '52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964',
  },
  {
    kind: 'wheel', name: 'sherpa_onnx-1.12.39-cp314-cp314-win_amd64.whl',
    url: 'https://files.pythonhosted.org/packages/d8/f0/d6757a20dcdc34a1c0a11f9e575c64a16c396d660c742c2066547240ecc0/sherpa_onnx-1.12.39-cp314-cp314-win_amd64.whl',
    bytes: 2_234_294, sha256: '8f870ab572582040fe080646a0f5d298a350617617609a208d3fbb5488a84222',
  },
  {
    kind: 'wheel', name: 'sherpa_onnx_core-1.12.39-py3-none-win_amd64.whl',
    url: 'https://files.pythonhosted.org/packages/eb/5b/83c633fadbdd06b518cef36c1615a978e7188032bd4fc39c136475ae429b/sherpa_onnx_core-1.12.39-py3-none-win_amd64.whl',
    bytes: 15_632_713, sha256: 'de09e871c7f2b6a1d870b7cc9df9339404528370c48bb12f24240bd448c2907e',
  },
  {
    kind: 'wheel', name: 'numpy-2.6.0-cp314-cp314-win_amd64.whl',
    url: 'https://files.pythonhosted.org/packages/48/1d/aeee1f52708337ff427aefb5b69e9eb32f78c03cae4bfdaa6c3740fe0d0a/numpy-2.6.0-cp314-cp314-win_amd64.whl',
    bytes: 14_277_821, sha256: '5b527e3b2b601d6c9cd38ff18bdc06c8a78f22d79f2c691044d0e21302c57774',
  },
  {
    kind: 'model', name: 'kokoro-multi-lang-v1_0.tar.bz2',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
    bytes: 349_894_751, sha256: '554078e536e7f426be00f3bda601307dbc26b3baa3607af962abe61fe167c25c',
  },
]

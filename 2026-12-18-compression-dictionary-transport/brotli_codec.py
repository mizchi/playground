"""Call libbrotli's raw shared-dictionary API through the Python standard library."""

import ctypes as c
from ctypes.util import find_library


QUALITY = 11
RAW_DICTIONARY = 0  # BROTLI_SHARED_DICTIONARY_RAW
FINISH = 2  # BROTLI_OPERATION_FINISH
DECODER_SUCCESS = 1  # BROTLI_DECODER_RESULT_SUCCESS


def library(name):
    path = find_library(name)
    if path is None:
        raise SystemExit(f"lib{name} is required (Brotli 1.1 or later)")
    return c.CDLL(path)


def bind(lib, name, result, *arguments):
    try:
        function = getattr(lib, name)
    except AttributeError as error:
        raise SystemExit(f"{name} requires libbrotli 1.1 or later") from error
    function.restype = result
    function.argtypes = arguments
    return function


_enc = library("brotlienc")
_dec = library("brotlidec")
_state = c.c_void_p
_size_ref = c.POINTER(c.c_size_t)
_cursor_ref = c.POINTER(c.c_char_p)

_create_encoder = bind(_enc, "BrotliEncoderCreateInstance", _state, _state, _state, _state)
_destroy_encoder = bind(_enc, "BrotliEncoderDestroyInstance", None, _state)
_set_parameter = bind(_enc, "BrotliEncoderSetParameter", c.c_int, _state, c.c_int, c.c_uint32)
_prepare = bind(_enc, "BrotliEncoderPrepareDictionary", _state,
                c.c_int, c.c_size_t, c.c_char_p, c.c_int, _state, _state, _state)
_destroy_dictionary = bind(_enc, "BrotliEncoderDestroyPreparedDictionary", None, _state)
_attach_encoder = bind(_enc, "BrotliEncoderAttachPreparedDictionary", c.c_int, _state, _state)
_max_size = bind(_enc, "BrotliEncoderMaxCompressedSize", c.c_size_t, c.c_size_t)
_compress = bind(_enc, "BrotliEncoderCompressStream", c.c_int,
                 _state, c.c_int, _size_ref, _cursor_ref, _size_ref, _cursor_ref, _size_ref)
_is_finished = bind(_enc, "BrotliEncoderIsFinished", c.c_int, _state)

_create_decoder = bind(_dec, "BrotliDecoderCreateInstance", _state, _state, _state, _state)
_destroy_decoder = bind(_dec, "BrotliDecoderDestroyInstance", None, _state)
_attach_decoder = bind(_dec, "BrotliDecoderAttachDictionary", c.c_int,
                       _state, c.c_int, c.c_size_t, c.c_char_p)
_decompress = bind(_dec, "BrotliDecoderDecompressStream", c.c_int,
                   _state, _size_ref, _cursor_ref, _size_ref, _cursor_ref, _size_ref)


def compress(data, dictionary=None):
    state = _create_encoder(None, None, None)
    if not state:
        raise ValueError("could not create Brotli encoder")
    prepared = None
    try:
        if not _set_parameter(state, 1, QUALITY):  # BROTLI_PARAM_QUALITY
            raise ValueError("could not set Brotli quality")
        if dictionary is not None:
            prepared = _prepare(RAW_DICTIONARY, len(dictionary), dictionary, QUALITY,
                                None, None, None)
            if not prepared or not _attach_encoder(state, prepared):
                raise ValueError("could not attach Brotli encoder dictionary")

        capacity = _max_size(len(data))
        output = c.create_string_buffer(capacity)
        available_in, available_out = c.c_size_t(len(data)), c.c_size_t(capacity)
        next_in, next_out = c.c_char_p(data), c.cast(output, c.c_char_p)
        success = _compress(state, FINISH, c.byref(available_in), c.byref(next_in),
                            c.byref(available_out), c.byref(next_out), None)
        if not success or not _is_finished(state) or available_in.value:
            raise ValueError("Brotli compression did not finish")
        return output[:capacity - available_out.value]
    finally:
        _destroy_encoder(state)
        if prepared:
            _destroy_dictionary(prepared)


def decompress(data, expected_size, dictionary=None):
    state = _create_decoder(None, None, None)
    if not state:
        raise ValueError("could not create Brotli decoder")
    try:
        if dictionary is not None and not _attach_decoder(state, RAW_DICTIONARY,
                                                          len(dictionary), dictionary):
            raise ValueError("could not attach Brotli decoder dictionary")

        output = c.create_string_buffer(expected_size)
        available_in, available_out = c.c_size_t(len(data)), c.c_size_t(expected_size)
        next_in, next_out = c.c_char_p(data), c.cast(output, c.c_char_p)
        result = _decompress(state, c.byref(available_in), c.byref(next_in),
                             c.byref(available_out), c.byref(next_out), None)
        if result != DECODER_SUCCESS or available_in.value or available_out.value:
            raise ValueError("Brotli stream did not decode to the expected size")
        return output.raw
    finally:
        _destroy_decoder(state)

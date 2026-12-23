// Takes the place of <setjmp.h> in the `shim` builds. setjmp costs nothing and
// longjmp traps, so these only run games that never raise an address error,
// illegal instruction, privilege violation, line A or line F.
typedef int jmp_buf[1];
#define setjmp(env) ((void)(env), 0)
#define longjmp(env, value) __builtin_trap()

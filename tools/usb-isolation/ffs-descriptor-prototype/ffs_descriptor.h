#ifndef EVO_FFS_DESCRIPTOR_H
#define EVO_FFS_DESCRIPTOR_H

#include <stddef.h>

#define EVO_FFS_DESCRIPTOR_SIZE 189u
#define EVO_FFS_PRIVATE_GUID "{A3E947AF-6E98-4B0C-9D86-38D91B97E1C2}"

/* Pure, allocation-free transform. Input and output must not overlap.
 * 1: exact reviewed legacy block rewritten; 0: not this block; -1: no space.
 * On 0/-1, output is untouched and output_size is set to zero.
 * This generates the Linux FunctionFS userspace ABI, NOT a raw USB wire blob. */
int evo_ffs_transform(const void *input, size_t input_size,
                      unsigned char *output, size_t output_capacity,
                      size_t *output_size);

#endif

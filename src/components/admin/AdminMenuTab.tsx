import React, { useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { ImagePlus, Pencil, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import { logOwnerAction } from '../../lib/auditLog';
import { DEMO_MENU_ITEMS } from '../../lib/seedMenu';
import {
  compressMenuPhotoFile,
  formatINR,
  getMenuPhotoSrc,
  sanitizeText,
} from '../../lib/utils';
import type { MenuItem, SpiceLevel } from '../../types';
import { useToast, VegMark } from '../ui/Common';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';
import { DishFallbackArt } from '../customer/MenuCard';

function AdminDishThumbnail({ src, alt }: { src: string; alt: string }) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(Boolean(imgRef.current?.complete && imgRef.current.naturalWidth > 0));
  }, [src]);

  return (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => setLoaded(true)}
      className={`h-full w-full object-cover transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03] ${
        loaded ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.03]'
      }`}
    />
  );
}

interface FormState {
  name: string;
  category: string;
  price: string;
  description: string;
  isVeg: boolean;
  spice: SpiceLevel;
  bestseller: boolean;
  prepTime: string;
  imageUrl: string;
  imageData: string;
  available: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  category: 'Mains',
  price: '280',
  description: '',
  isVeg: true,
  spice: 'mild',
  bestseller: false,
  prepTime: '15',
  imageUrl: '',
  imageData: '',
  available: true,
};

function isHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function AdminMenuTab({ menuItems }: { menuItems: MenuItem[] }) {
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);

  const openCreate = () => {
    setEditingItem(null);
    setForm(EMPTY_FORM);
    setPhotoError(null);
    setModalOpen(true);
  };

  const openEdit = (item: MenuItem) => {
    setEditingItem(item);
    setForm({
      name: item.name,
      category: item.category,
      price: String(item.price),
      description: item.description,
      isVeg: item.isVeg,
      spice: item.spice,
      bestseller: item.bestseller,
      prepTime: String(item.prepTime),
      imageUrl: item.imageUrl || '',
      imageData: item.imageData || '',
      available: item.available,
    });
    setPhotoError(null);
    setModalOpen(true);
  };

  const handlePhotoFile = async (file: File | undefined | null) => {
    if (!file) return;
    setPhotoError(null);
    if (!file.type.startsWith('image/')) {
      const msg = 'Please select an image file (JPG, PNG, or WebP).';
      setPhotoError(msg);
      showToast(msg);
      return;
    }

    setProcessingPhoto(true);
    try {
      const compressed = await compressMenuPhotoFile(file);
      setForm((prev) => ({ ...prev, imageData: compressed }));
      showToast('Photo ready.');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Could not process that image. Please try another.';
      setPhotoError(msg);
      showToast(msg);
    } finally {
      setProcessingPhoto(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemovePhoto = () => {
    setPhotoError(null);
    setForm((prev) => ({ ...prev, imageData: '', imageUrl: '' }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (processingPhoto) return;

    const name = sanitizeText(form.name, 100);
    const category = sanitizeText(form.category, 50) || 'Mains';
    const price = Math.max(0, Math.min(100000, Number(form.price) || 0));
    const prepTime = Math.max(1, Math.min(180, Math.round(Number(form.prepTime) || 15)));
    const description = sanitizeText(form.description, 400);
    const imageUrl = form.imageUrl.trim();
    const imageData = form.imageData.trim();

    if (!name) {
      showToast('Dish name is required.');
      return;
    }
    if (imageUrl && !isHttpsUrl(imageUrl)) {
      showToast('Image URL must start with https:// or leave empty.');
      return;
    }

    setSaving(true);
    const payload = {
      name,
      category,
      price,
      description,
      isVeg: form.isVeg,
      spice: form.spice,
      bestseller: form.bestseller,
      prepTime,
      imageUrl: imageUrl.slice(0, 2000),
      imageData,
      available: form.available,
    };

    try {
      if (editingItem) {
        await updateDoc(doc(db, 'menu', editingItem.id), payload);
        void logOwnerAction('menu_item_updated', editingItem.id, `Updated dish "${name}"`);
        showToast(`${name} updated.`);
      } else {
        const createdRef = await addDoc(collection(db, 'menu'), payload);
        void logOwnerAction('menu_item_created', createdRef.id, `Created dish "${name}"`);
        showToast(`${name} added to menu.`);
      }
      setModalOpen(false);
    } catch (err) {
      showToast('Could not save dish.');
      try {
        handleFirestoreError(
          err,
          editingItem ? OperationType.UPDATE : OperationType.CREATE,
          'menu'
        );
      } catch {
        // Logged
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAvailable = async (item: MenuItem) => {
    try {
      await updateDoc(doc(db, 'menu', item.id), { available: !item.available });
      void logOwnerAction(
        'menu_availability_toggled',
        item.id,
        `Marked "${item.name}" ${!item.available ? 'available' : 'sold out'}`
      );
      showToast(`${item.name} marked ${!item.available ? 'available' : 'sold out'}.`);
    } catch (err) {
      showToast('Could not update availability.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `menu/${item.id}`);
      } catch {
        // Logged
      }
    }
  };

  const handleDelete = async (item: MenuItem) => {
    try {
      await deleteDoc(doc(db, 'menu', item.id));
      void logOwnerAction('menu_item_deleted', item.id, `Deleted dish "${item.name}"`);
      showToast(`${item.name} deleted.`);
    } catch (err) {
      showToast('Could not delete dish.');
      try {
        handleFirestoreError(err, OperationType.DELETE, `menu/${item.id}`);
      } catch {
        // Logged
      }
    }
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const existingNames = new Set(menuItems.map((m) => m.name.toLowerCase()));
      const toInsert = DEMO_MENU_ITEMS.filter(
        (d) => !existingNames.has(d.name.toLowerCase())
      );

      if (toInsert.length === 0) {
        showToast('All 12 demo items are already in your menu.');
        return;
      }

      const batch = writeBatch(db);
      toInsert.forEach((item) => {
        const ref = doc(collection(db, 'menu'));
        batch.set(ref, item);
      });
      await batch.commit();
      void logOwnerAction(
        'menu_demo_seeded',
        'menu',
        `Seeded ${toInsert.length} demo menu item(s)`
      );
      showToast(`Added ${toInsert.length} demo dishes to your menu.`);
    } catch (err) {
      showToast('Could not seed demo items.');
      try {
        handleFirestoreError(err, OperationType.WRITE, 'menu');
      } catch {
        // Logged
      }
    } finally {
      setSeeding(false);
    }
  };

  const previewSrc = getMenuPhotoSrc({
    imageData: form.imageData,
    imageUrl: isHttpsUrl(form.imageUrl) ? form.imageUrl : '',
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Menu</h2>
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            {menuItems.length} dishes · Live across all tables
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={seeding}
            onClick={() => void handleSeedDemo()}
            className="spring-transition min-h-[42px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{seeding ? 'Seeding...' : 'Seed 12 demo items'}</span>
          </button>

          <button
            type="button"
            onClick={openCreate}
            className="spring-transition min-h-[42px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-1.5 active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />
            <span>Add dish</span>
          </button>
        </div>
      </div>

      {menuItems.length === 0 ? (
        <div className="fade-enter rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-12 text-center space-y-4">
          <p className="text-base font-medium">Your menu is empty</p>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Add your dishes manually or start instantly with 12 curated Indian dishes.
          </p>
          <button
            type="button"
            disabled={seeding}
            onClick={() => void handleSeedDemo()}
            className="spring-transition min-h-[44px] px-6 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium active:scale-[0.98]"
          >
            Seed 12 demo items
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {menuItems.map((item, idx) => {
            const photoSrc = getMenuPhotoSrc(item);
            return (
              <div
                key={item.id}
                style={{ '--stagger-delay': `${Math.min(idx, 8) * 28}ms` } as React.CSSProperties}
                className={`group card-stagger-enter card-hover rounded-[22px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 overflow-hidden flex flex-col ${
                  !item.available ? 'opacity-60' : ''
                }`}
              >
                <div className="aspect-[4/3] w-full bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
                  {photoSrc ? (
                    <AdminDishThumbnail src={photoSrc} alt={item.name} />
                  ) : (
                    <DishFallbackArt name={item.name} />
                  )}
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <VegMark isVeg={item.isVeg} />
                        <h3 className="text-sm font-bold truncate">{item.name}</h3>
                      </div>
                      <span className="text-sm font-bold tabular-nums shrink-0">
                        {formatINR(item.price)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs font-normal text-neutral-500">
                      {item.category} · {item.prepTime} min
                      {item.bestseller ? ' · Bestseller' : ''}
                    </p>
                    <p className="mt-2 text-xs font-normal text-neutral-600 dark:text-neutral-400 line-clamp-2">
                      {item.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-100 dark:border-neutral-900">
                    <button
                      type="button"
                      onClick={() => void handleToggleAvailable(item)}
                      className={`spring-transition min-h-[38px] px-3.5 rounded-full border text-xs font-medium active:scale-[0.98] ${
                        item.available
                          ? 'border-neutral-300 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-900'
                          : 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                      }`}
                    >
                      {item.available ? 'In stock' : 'Sold out'}
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEdit(item)}
                        aria-label={`Edit ${item.name}`}
                        className="spring-transition h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        aria-label={`Delete ${item.name}`}
                        className="spring-transition h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Dish Modal */}
      <AnimatePresence>
        {modalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
            onClick={() => setModalOpen(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              initial={{ opacity: 0, y: 24, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-4 border-b border-neutral-100 dark:border-neutral-900">
                <h3 className="text-lg font-bold tracking-tight">
                  {editingItem ? 'Edit dish' : 'Add new dish'}
                </h3>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label="Close form"
                  className="spring-transition h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

            <form onSubmit={(e) => void handleSave(e)} className="mt-4 space-y-4">
              {/* Photo Upload + Drag-and-Drop + Live 4:3 Preview */}
              <div className="space-y-2.5">
                <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300">
                  Dish photo (4:3, auto-compressed under 80 KB)
                </label>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => void handlePhotoFile(e.target.files?.[0])}
                  className="hidden"
                />

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDraggingOver(true);
                  }}
                  onDragLeave={() => setDraggingOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDraggingOver(false);
                    void handlePhotoFile(e.dataTransfer.files?.[0]);
                  }}
                  className={`relative aspect-[4/3] w-full rounded-[16px] border overflow-hidden flex items-center justify-center transition-colors ${
                    draggingOver
                      ? 'border-black dark:border-white bg-neutral-100 dark:bg-neutral-900'
                      : 'border-dashed border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900'
                  }`}
                >
                  {previewSrc ? (
                    <img
                      src={previewSrc}
                      alt={form.name || 'Dish preview'}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex flex-col items-center justify-center gap-2 p-6 text-center text-neutral-500 dark:text-neutral-400 hover:text-black dark:hover:text-white transition-colors"
                    >
                      <ImagePlus className="h-6 w-6" strokeWidth={1.5} />
                      <span className="text-xs font-medium">
                        Drop a photo here or choose an image
                      </span>
                    </button>
                  )}

                  <AnimatePresence>
                    {processingPhoto && (
                      <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.16, ease: APPLE_EASE }}
                        className="absolute inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center text-white text-xs font-medium"
                      >
                        Processing photo...
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={processingPhoto}
                    onClick={() => fileInputRef.current?.click()}
                    className="spring-transition min-h-[38px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{previewSrc ? 'Replace photo' : 'Choose photo'}</span>
                  </button>

                  {previewSrc && (
                    <button
                      type="button"
                      disabled={processingPhoto}
                      onClick={handleRemovePhoto}
                      className="spring-transition min-h-[38px] px-4 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-black dark:hover:text-white disabled:opacity-50"
                    >
                      Remove photo
                    </button>
                  )}
                </div>

                {photoError && (
                  <p className="text-xs text-neutral-700 dark:text-neutral-300 rounded-[12px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 px-3 py-2">
                    {photoError}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Dish name
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full min-h-[44px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 text-base"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Category
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={50}
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    placeholder="Starters, Mains, Breads..."
                    className="w-full min-h-[44px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 text-base"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Price (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    step="1"
                    required
                    value={form.price}
                    onChange={(e) => setForm({ ...form, price: e.target.value })}
                    className="w-full min-h-[44px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 text-base"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Prep (min)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={180}
                    required
                    value={form.prepTime}
                    onChange={(e) => setForm({ ...form, prepTime: e.target.value })}
                    className="w-full min-h-[44px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 text-base"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                    Spice
                  </label>
                  <select
                    value={form.spice}
                    onChange={(e) => setForm({ ...form, spice: e.target.value as SpiceLevel })}
                    className="w-full min-h-[44px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-2.5 text-base"
                  >
                    <option value="none">None</option>
                    <option value="mild">Mild</option>
                    <option value="medium">Medium</option>
                    <option value="hot">Hot</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 py-2 text-base"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Or paste image URL (https://..., optional)
                </label>
                <input
                  type="text"
                  maxLength={2000}
                  value={form.imageUrl}
                  onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
                  placeholder="https://..."
                  className="w-full min-h-[44px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3 text-base"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-medium min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isVeg}
                    onChange={(e) => setForm({ ...form, isVeg: e.target.checked })}
                    className="h-4 w-4 accent-black dark:accent-white"
                  />
                  <span>Vegetarian</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.bestseller}
                    onChange={(e) => setForm({ ...form, bestseller: e.target.checked })}
                    className="h-4 w-4 accent-black dark:accent-white"
                  />
                  <span>Bestseller</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.available}
                    onChange={(e) => setForm({ ...form, available: e.target.checked })}
                    className="h-4 w-4 accent-black dark:accent-white"
                  />
                  <span>Available</span>
                </label>
              </div>

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="spring-transition flex-1 min-h-[46px] rounded-full border border-neutral-200 dark:border-neutral-800 text-sm font-medium hover:bg-neutral-50 dark:hover:bg-neutral-900 active:scale-[0.98]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || processingPhoto}
                  className="spring-transition flex-1 min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save dish'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}

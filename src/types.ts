export type TemplateField = {
  id: string;
  name: string; // The label shown to the user (e.g., "اسم الطالب")
  x: number; // Percentage of image width (0 to 100)
  y: number; // Percentage of image height (0 to 100)
  color: string;
  fontSize: number; // Percentage of image height (0 to 100)
  align: 'left' | 'center' | 'right';
  fontFamily: string;
  isDate?: boolean;
};

export type QalebTemplate = {
  version: string;
  baseImage: string; // Base64 encoded image string
  width: number; // Original image width
  height: number; // Original image height
  fields: TemplateField[];
};

/** Indian states and union territories, grouped into the six zones used for company staff territories. */
export const ZONES: { zone: string; states: string[] }[] = [
  { zone: 'North', states: ['Chandigarh', 'Delhi', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Ladakh', 'Punjab', 'Rajasthan', 'Uttarakhand'] },
  { zone: 'Central', states: ['Chhattisgarh', 'Madhya Pradesh', 'Uttar Pradesh'] },
  { zone: 'East', states: ['Bihar', 'Jharkhand', 'Odisha', 'West Bengal', 'Andaman and Nicobar Islands'] },
  { zone: 'North-East', states: ['Arunachal Pradesh', 'Assam', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Sikkim', 'Tripura'] },
  { zone: 'West', states: ['Dadra and Nagar Haveli and Daman and Diu', 'Goa', 'Gujarat', 'Maharashtra'] },
  { zone: 'South', states: ['Andhra Pradesh', 'Karnataka', 'Kerala', 'Lakshadweep', 'Puducherry', 'Tamil Nadu', 'Telangana'] },
];

export const ALL_STATES: string[] = ZONES.flatMap((z) => z.states);

export function zoneOfState(state: string | null | undefined): string | null {
  if (!state) return null;
  return ZONES.find((z) => z.states.includes(state))?.zone ?? null;
}

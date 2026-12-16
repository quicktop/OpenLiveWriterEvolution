import React from 'react'

export function NewCategories({t,form,tree,change}){
 const parent=form.categoryParent||'0'
 const missing=parent!=='0'&&!tree.some(c=>String(c.id)===parent)
 return <div className="new-categories">
  <input aria-label={t('新分類','New categories')} placeholder={t('新分類，以逗號分隔','New categories, comma separated')}
   value={form.newCategories} onChange={e=>change({newCategories:e.target.value})}/>
  <label>{t('上層分類','Parent category')}
   <select value={parent} disabled={!form.newCategories.trim()} onChange={e=>{
    const id=e.target.value
    change({categoryParent:id,categoryParentName:tree.find(c=>String(c.id)===id)?.name||''})
   }}>
    <option value="0">{t('無上層（頂層分類）','None (top level)')}</option>
    {missing&&<option value={parent}>{form.categoryParentName||'#'+parent} ({t('未載入','Not loaded')})</option>}
    {tree.map(c=><option key={c.id} value={c.id}>{'— '.repeat(c.depth)}{c.name}</option>)}
   </select>
  </label>
 </div>
}

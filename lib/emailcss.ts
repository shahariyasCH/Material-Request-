// Shared by the emails (in their <head>) and the app pages that show the same MRF/LPO forms.
/** Phone rules for every email. Gmail, Apple Mail and Outlook apps honour these; desktop keeps the full layout. */
export const EMAIL_CSS = `
@media only screen and (max-width:620px){
  .mr-body{padding:14px 12px!important}
  .mr-bar{font-size:15px!important;padding:12px!important}
  .mr-btn{display:block!important;margin:8px 0!important;text-align:center!important;padding:12px 16px!important}
  .mr-title{font-size:20px!important}
  table.mr-rt,table.mr-rt>tbody,table.mr-rt>tbody>tr,table.mr-rt>tbody>tr>td,table.mr-rt>tr,table.mr-rt>tr>td{display:block!important;width:auto!important;box-sizing:border-box}
  table.mr-rt tr.mr-head,table.mr-rt tr.mr-empty,table.mr-rt td.mr-empty{display:none!important}
  table.mr-rt tr{padding:8px 0!important;border-bottom:1px solid #d9d6e8!important}
  table.mr-rt td{border:0!important;padding:3px 10px!important;text-align:left!important;height:auto!important}
  .mr-lbl{display:inline!important}
  table.mr-stack,table.mr-stack>tbody,table.mr-stack>tbody>tr,table.mr-stack>tbody>tr>td,table.mr-stack>tr,table.mr-stack>tr>td{display:block!important;width:auto!important;margin-bottom:8px}
  table.mr-stack td{height:auto!important;padding:12px!important}
  table.mr-stack td.mr-gap{display:none!important}
  .mr-wm{font-size:40px!important}
}`;

